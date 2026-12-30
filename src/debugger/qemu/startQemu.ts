import { realpathSync, rmSync } from "node:fs";
import { chmod, constants, copyFile, lchown, mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { installContainers } from "../../shared/index.ts";
import { type Connected, runCommand } from "../connect.ts";
import { callerOfSudo, findBubblewrap, GUIDE, inBubblewrap, type Isolated, MAX_PROCESSES, type Unpacked, type User, userOf } from "./bubblewrap.ts";
import { findMachine, inMachine, type Machine } from "./machine.ts";
import { splitProcesses } from "./processes.ts";
import type { Recorded } from "./recorded.ts";

/** Who talks with a program through the network, which has only that program, `protocol` "any": the one that the program uses. `serve`: it answers each connection to the port, and each packet of UDP, with the file. `send`: it sends the files to the port in one conversation, each one after the answer to the one before. */
export interface Peer { kind: "serve" | "send"; protocol: "tcp" | "udp" | "any"; port: number; files: readonly string[] }

/** "alone": nothing listened at its port, or nothing connected to it. "otherToo": the file went with one protocol, and the port has the other one too. `problem`: why the file could not go. */
export type Met = "met" | "alone" | "otherToo" | { problem: string };

/** What the program answered after one file of a `send`, until the next one went. */
export interface Heard { file: string; bytes: Uint8Array }

/** A program of Linux for x86-64 to run in QEMU, on any computer. */
export interface QemuProgram {
  /** An absolute path. */
  path: string;
  /** The words that come after the program, as in a shell. */
  words: string;
  /** The file that the program reads from stdin. null: it is empty. */
  input: string | null;
  /** What its environment has besides the usual, such as `QUERY_STRING=a=1`. */
  variables: readonly string[];
  peers: readonly Peer[];
  /** It runs as root of the container, which can change its user, as a server does when it starts. */
  isRoot: boolean;
  /** The loader that the program names. null: a static program. */
  loader: string | null;
  /** A folder with the files of a system, such as the root of a firmware image, for its libraries. null: those of Debian. */
  system: string | null;
  /** Files of other libraries that the program needs, by the names that it uses. */
  libraries: ReadonlyMap<string, string>;
  /** A folder of gander, for what lives as long as the program. */
  temporary: string;
  /** Gets what the program did, when all ended. null: nobody wants it, and the program is a bit faster. */
  record: ((recorded: Recorded) => void) | null;
  /** The files that the program writes and somebody wants, by their paths there. `give` gets those that it left, when all ended. null: none. */
  results: { paths: readonly string[]; give: (files: ReadonlyMap<string, Uint8Array>) => void } | null;
  /** Gets all that the program writes to its terminal, as it comes. null: nobody wants more than the end. */
  onOutput: ((bytes: Uint8Array) => void) | null;
  /** Hears each half a second that the program waits for something after it answered to every `send`. */
  onWait?: () => void;
  /** Hears how each peer met the program, when all ended. */
  onMet?: (peer: Peer, how: Met) => void;
  /** Hears what the program answered to a `send`, when all ended. */
  onHeard?: (peer: Peer, answers: readonly Heard[]) => void;
}

const DEBIAN = "/usr/x86_64-linux-gnu";
const DEBIAN_LOADER = "/lib64/ld-linux-x86-64.so.2";
/** What root needs to be another user and to work with the files of others. Docker gives these ones, and more, without asking. */
const OF_ROOT = ["CHOWN", "DAC_OVERRIDE", "FOWNER", "KILL", "SETGID", "SETUID", "SYS_CHROOT"];
/** Folders that the container has for itself. Those of the user with the same name go to another place. */
const OWN_FOLDERS = /^\/(?:bin|dev|etc|given|lib\w*|proc|run|sbin|sys|system|tmp$|usr|var$)(?:\/|$)/;
/** Docker answers in much less than a second. When its virtual machine sleeps, it needs some seconds more. */
const ANSWER_SECONDS = 20;

export const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * Starts a program in QEMU, stopped at its first instruction. It runs isolated, without network, and can only read
 * the folder of the program and the current one, and it is not a safe place for malware. `say`: gets what takes long.
 */
export async function startQemu({ path, words, input, variables, peers, isRoot, loader, system, libraries, temporary, record, results, onOutput, onWait, onMet, onHeard }: QemuProgram, say: (text: string) => void): Promise<Connected | { problem: string }> {
  if (system === null && loader !== null && loader !== DEBIAN_LOADER) return { problem: `the program needs ${loader}. Give the folder of its system with --libraries, such as the root of a firmware image` };
  const user = await userOf(isRoot, realpathSync(path));
  const capabilities = isRoot ? OF_ROOT : [];
  const runner = await findRunner(user, capabilities, say);
  if ("problem" in runner) return runner;
  const low = "folder" in runner && !runner.hasAllPorts && peers.find(({ port }) => port < 1024);
  if (low) return { problem: `this system does not let a program have the port ${low.port}, which is under 1024. See ${GUIDE}` };
  const isForCaller = callerOfSudo() !== null && user.id !== 0;
  // The folder of the user is one that the user can change while root works in it. In /tmp, nobody else can.
  const given = await copyGiven(isForCaller ? "/tmp" : temporary, input, peers, libraries);
  if (isForCaller) {
    await Promise.all((await readdir(given, { recursive: true })).map((name) => lchown(join(given, name), user.id, user.group)));
    await lchown(given, user.id, user.group); // the last one, because then the user can change what is in it
  }
  const all = withLibraries(variables, libraries);
  const inside = placeInside({ path, input, peers, system }, given, process.cwd());
  const wants = { ...(record && { GANDER_RECORD: "1" }), ...(results && { GANDER_GET: results.paths.join("\n") }) };
  const isolated = { inside, user, capabilities, variables: wants };
  const command = "folder" in runner ? [...await inBubblewrap(runner, isolated), "sh", "/start.sh"] : "machine" in runner ? inMachine(runner, isolated) : inContainer(runner, isolated);
  const started = start(`${[...command, ...inside.command, String(all.length), ...all].map(quote).join(" ")} ${words}`, onOutput);
  removeAfter(started, given);
  return splitProcesses(started, {
    record, onWait,
    take: results && ((files) => results.give(new Map([...files].map(([line, bytes]) => [results.paths[line]!, bytes])))),
    onMet: peers.length === 0 || !onMet ? null : (peer, how) => onMet(peers[peer]!, readMet(how)),
    onHeard: onHeard && ((peer, pieces) => onHeard(peers[peer]!, readHeard(peers[peer]!.files, pieces))),
  });
}

function removeAfter(started: Connected, folder: string): void {
  const clean = () => rmSync(folder, { recursive: true, force: true });
  process.once("exit", clean); // gander can end before the program
  started.ended.then(() => { process.off("exit", clean); clean(); });
}

/** The variables of the user are the last ones, so they win. */
const withLibraries = (variables: readonly string[], libraries: QemuProgram["libraries"]) => (libraries.size === 0 ? variables : ["LD_LIBRARY_PATH=/given/libraries", ...variables]);

/** What runs the programs: the files of our image with bubblewrap or in a virtual machine of macOS, or a container of that image. */
type Runner = Unpacked | Machine | { container: string; image: string };

async function findRunner(user: User, capabilities: readonly string[], say: (text: string) => void): Promise<Runner | { problem: string }> {
  const own = await findOwn(user, capabilities);
  if (!("problem" in own)) return own;
  const container = Bun.which("docker") ?? Bun.which("podman");
  if (container === null) return nothingRuns(own);
  const image = await prepareImage(container, say);
  return typeof image === "string" ? { container, image } : { problem: `${image.problem}. gander can also use ${own.name}, but ${own.problem}` };
}

/** `own`: what this system could use without Docker, and why it does not work. */
export const nothingRuns = (own: { name: string; problem: string }) => ({
  problem: `to run a program, gander needs Docker or Podman, and none is installed. Install one with: ${installContainers()}\ngander can also use ${own.name}, but ${own.problem}`,
});

/** What this system has to run programs without Docker, or why it does not work. */
async function findOwn(user: User, capabilities: readonly string[]): Promise<Unpacked | Machine | { name: string; problem: string }> {
  const image = await imageName();
  const [name, found] = process.platform === "darwin" ? ["a virtual machine of its own", await findMachine(image)] : ["bubblewrap", await findBubblewrap(image, user, capabilities)];
  return "problem" in found ? { name, ...found } : found;
}

function inContainer({ container, image }: { container: string; image: string }, { inside, user, capabilities, variables }: Isolated): string[] {
  return [
    container, "run", "--rm", "-i", "--network=none", "--cap-drop=ALL", "--security-opt=no-new-privileges", `--pids-limit=${MAX_PROCESSES}`,
    `--user=${user.id}:${user.group}`, ...capabilities.map((name) => `--cap-add=${name}`),
    "--tmpfs=/tmp:exec", "--sysctl=net.ipv4.ip_unprivileged_port_start=0", ...Object.entries(variables).map(([name, value]) => `--env=${name}=${value}`),
    ...inside.mounts.map(({ from, to }) => mount(from, to)), `--workdir=${inside.workdir}`, image,
  ];
}

/**
 * Copies the input, the files of the peers and the libraries to a new folder. On macOS, a container that gets a file which changed a moment
 * ago can still see its old size, and then the program reads only a part of it. A new file has no old size.
 */
export async function copyGiven(temporary: string, input: string | null, peers: readonly Peer[], libraries: QemuProgram["libraries"]): Promise<string> {
  await mkdir(temporary, { recursive: true });
  const given = realpathSync(await mkdtemp(join(temporary, "given-")));
  const files = [...(input === null ? [] : [{ file: input, name: "input" }]), ...peers.flatMap(({ files }, index) => files.map((file, i) => ({ file, name: `peer${index}-${i}` }))), ...[...libraries].map(([name, file]) => ({ file, name: join("libraries", name) }))];
  if (libraries.size > 0) await mkdir(join(given, "libraries"));
  await Promise.all(files.map(async ({ file, name }) => {
    if ((await stat(file)).isFile()) await copyFile(file, join(given, name), constants.COPYFILE_FICLONE); // most disks do not copy the data
    else await writeFile(join(given, name), await readFile(file)); // such as /dev/null, or what `<(...)` of a shell gives
  }));
  if (libraries.size > 0) { // a program of root can change its user, and it still has to read them
    await Promise.all([chmod(given, 0o711), chmod(join(given, "libraries"), 0o755), ...[...libraries.keys()].map((name) => chmod(join(given, "libraries", name), 0o644))]);
  }
  return given;
}

/** What the program sees of this computer: folders that it can only read, with their places there, and the words for `start.sh`. */
export interface Inside { mounts: readonly { from: string; to: string }[]; workdir: string; command: string[] }

/** `given`: what `copyGiven` made. `current`: the folder of the user, so the program finds the files that its arguments name. */
export function placeInside({ path, input, peers, system }: Pick<QemuProgram, "path" | "input" | "peers" | "system">, given: string, current: string): Inside {
  const real = realpathSync(path); // a link can go to another folder
  const folder = dirname(real);
  // The whole disk, or all that the user has, is too much for a program that nobody knows.
  const homes = [homedir(), ...homeOfCaller()];
  const work = ["/", ...homes, ...homes.map((home) => dirname(home))].includes(current) ? folder : current;
  const mounts = [...new Set([folder, work])].map((each) => ({ from: each, to: placeOf(each) }));
  mounts.push({ from: given, to: "/given" });
  if (system !== null) mounts.push({ from: realpathSync(system), to: "/system" });
  return {
    mounts, workdir: placeOf(work),
    command: [system === null ? DEBIAN : "/system", input === null ? "/dev/null" : "/given/input", linesOf(peers.map((peer, index) => ({ ...peer, files: peer.files.map((_, i) => `/given/peer${index}-${i}`) }))), path, join(placeOf(folder), basename(real))],
  };
}

/** With sudo, `homedir` is the one of root. */
function homeOfCaller(): string[] {
  const caller = callerOfSudo();
  const home = caller && Bun.spawnSync(["getent", "passwd", String(caller.id)]).stdout.toString().split(":")[5];
  return home ? [realpathSync(home)] : [];
}

const readMet = (how: string): Met => (how === "" ? "alone" : how.startsWith("met ") ? "met" : how.startsWith("both ") ? "otherToo" : { problem: how });

/** Joins the pieces after each file. */
function readHeard(files: readonly string[], pieces: Uint8Array): Heard[] {
  const view = new DataView(pieces.buffer, pieces.byteOffset, pieces.length);
  const found = files.map((): Uint8Array[] => []);
  for (let at = 0; at + 8 <= pieces.length;) {
    const [file, size] = [view.getUint32(at, true), view.getUint32(at + 4, true)];
    found[file]!.push(pieces.subarray(at + 8, at + 8 + size));
    at += 8 + size;
  }
  return found.flatMap((parts, index) => (parts.length === 0 ? [] : [{ file: files[index]!, bytes: new Uint8Array(Buffer.concat(parts)) }]));
}

const linesOf = (peers: readonly Peer[]) => peers.map(({ kind, protocol, port, files }) => `${kind} ${protocol} ${port} ${files.join(" ")}`).join("\n");

const placeOf = (folder: string) => (OWN_FOLDERS.test(folder) ? `/host${folder}` : folder);

/** Each part is a field of CSV, because a name can have commas and quotes. */
export const mount = (from: string, to: string) => `--mount=${["type=bind", `source=${from}`, `target=${to}`, "readonly"].map((part) => (/[",]/.test(part) ? `"${part.replaceAll('"', '""')}"` : part)).join(",")}`;

function start(command: string, onOutput: QemuProgram["onOutput"]): Connected {
  const { process, ...connected } = runCommand(command, onOutput);
  return { ...connected, ...(onOutput && { recorded: connected.ended }), interrupt: () => process.kill("SIGINT") };
}

/** Where CI publishes the image of each version of its files. */
const PUBLISHED = "ghcr.io/plumarius/gander-qemu";

/** Another one when a file of it changes. */
export async function imageName(): Promise<string> {
  const hash = new Bun.CryptoHasher("sha256");
  const patches = [...new Bun.Glob("patches/*.patch").scanSync(import.meta.dir)].sort();
  for (const file of ["Dockerfile", "packages.sh", ...patches, "relay.c", "start.sh", "talk.c"]) hash.update(await Bun.file(join(import.meta.dir, file)).bytes());
  return `${PUBLISHED}:${hash.digest("hex").slice(0, 12)}`;
}

/** "noAnswer": Docker is there, but its server is stuck, and would keep gander waiting forever. */
export async function findImage(container: string, image: string, seconds = ANSWER_SECONDS): Promise<"found" | "missing" | "noAnswer"> {
  const asked = Bun.spawn([container, "image", "inspect", image], { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: seconds * 1000, killSignal: "SIGKILL" });
  const code = await asked.exited;
  return code === 0 ? "found" : asked.signalCode === "SIGKILL" ? "noAnswer" : "missing";
}

/** For the tests that need QEMU. `isRoot`: for a program that runs as root. */
export async function hasImage(isRoot = false): Promise<boolean> {
  if (!("problem" in await findOwn(await userOf(isRoot, process.execPath), isRoot ? OF_ROOT : []))) return true;
  const docker = Bun.which("docker");
  return docker !== null && (await findImage(docker, await imageName())) === "found";
}

/** Downloads the image the first time, and again when its files change. Nobody published it when the files changed here, and then it builds it. */
export async function prepareImage(container: string, say: (text: string) => void): Promise<string | { problem: string }> {
  const image = await imageName();
  const found = await findImage(container, image);
  if (found === "noAnswer") return { problem: `${container} does not answer after ${ANSWER_SECONDS} seconds. Look if it works with: ${basename(container)} ps` };
  if (found === "found") return image;
  say("Downloading the image with QEMU, of about 9 MB. This happens only once");
  if ((await Bun.$`${container} pull ${image}`.quiet().nothrow()).exitCode === 0) return image;
  say("There is no image to download, so gander builds it. This happens only once, and takes a minute or two");
  const built = await Bun.$`${container} build -t ${image} ${import.meta.dir}`.quiet().nothrow();
  return built.exitCode === 0 ? image : { problem: `${container} cannot build the image with QEMU: ${built.stderr.toString().trim().split("\n").slice(-3).join(" ")}` };
}
