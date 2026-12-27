import { realpathSync, rmSync } from "node:fs";
import { chmod, constants, copyFile, mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { type Connected, runCommand } from "../connect.ts";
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
const ROOT = ["CHOWN", "DAC_OVERRIDE", "FOWNER", "KILL", "SETGID", "SETUID", "SYS_CHROOT"];
/** Folders that the container has for itself. Those of the user with the same name go to another place. */
const OWN_FOLDERS = /^\/(?:bin|dev|etc|given|lib\w*|proc|run|sbin|sys|system|tmp$|usr|var$)(?:\/|$)/;
/** Docker answers in much less than a second. When its virtual machine sleeps, it needs some seconds more. */
const ANSWER_SECONDS = 20;
const SCRIPT = join(import.meta.dir, "start.sh");

export const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * Starts a program in QEMU, stopped at its first instruction. It runs in a container without network that can only read
 * the folder of the program and the current one, and it is not a safe place for malware. `say`: gets what takes long.
 */
export async function startQemu({ path, words, input, variables, peers, isRoot, loader, system, libraries, temporary, record, results, onOutput, onWait, onMet, onHeard }: QemuProgram, say: (text: string) => void): Promise<Connected | { problem: string }> {
  if (system === null && loader !== null && loader !== DEBIAN_LOADER) return { problem: `the program needs ${loader}. Give the folder of its system with --libraries, such as the root of a firmware image` };
  const container = Bun.which("docker") ?? Bun.which("podman");
  if (container === null) {
    if (record !== null) return { problem: "to record what the program runs, gander needs Docker or Podman" };
    if (results !== null) return { problem: "to get a file of the program, gander needs Docker or Podman. Without them, the program writes its files on this computer" };
    if (isRoot) return { problem: "to run a program as root, gander needs Docker or Podman" };
    if (peers.length > 0) return { problem: "to talk with a program through the network, gander needs Docker or Podman" };
    if (process.platform !== "linux" || !Bun.which("qemu-x86_64") || !Bun.which("socat")) return { problem: "QEMU needs Docker or Podman. On Linux, qemu-user and socat are enough" };
    const given = await copyGiven(temporary, null, [], libraries);
    const all = withLibraries(variables, libraries, given);
    const started = start(`sh ${[SCRIPT, system ?? DEBIAN, input ?? "/dev/null", "", path, path, String(all.length), ...all].map(quote).join(" ")} ${words}`, onOutput);
    removeAfter(started, given);
    return started;
  }
  const image = await prepareImage(container, say);
  if (typeof image !== "string") return image;
  const given = await copyGiven(temporary, input, peers, libraries);
  const all = withLibraries(variables, libraries, "/given");
  const { options, command } = inContainer({ path, input, peers, system }, given, process.cwd());
  const started = start(`${[container, "run", "--rm", "-i", "--network=none", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=512", ...(isRoot ? ["--user=0:0", ...ROOT.map((name) => `--cap-add=${name}`)] : [`--user=${process.getuid!()}:${process.getgid!()}`]), "--tmpfs=/tmp:exec", "--sysctl=net.ipv4.ip_unprivileged_port_start=0", ...(record === null ? [] : ["--env=GANDER_RECORD=1"]), ...(results === null ? [] : [`--env=GANDER_GET=${results.paths.join("\n")}`]), ...options, image, ...command, String(all.length), ...all].map(quote).join(" ")} ${words}`, onOutput);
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
const withLibraries = (variables: readonly string[], libraries: QemuProgram["libraries"], given: string) => (libraries.size === 0 ? variables : [`LD_LIBRARY_PATH=${given}/libraries`, ...variables]);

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

/** What the container has of this computer, and the words for `start.sh`. `given`: what `copyGiven` made. `current`: the folder of the user, so the program finds the files that its arguments name. */
export function inContainer({ path, input, peers, system }: Pick<QemuProgram, "path" | "input" | "peers" | "system">, given: string, current: string): { options: string[]; command: string[] } {
  const real = realpathSync(path); // a link can go to another folder
  const folder = dirname(real);
  // The whole disk, or all that the user has, is too much for a program that nobody knows.
  const work = [dirname(homedir()), homedir(), "/"].includes(current) ? folder : current;
  const options = [...new Set([folder, work])].map((each) => mount(each, placeOf(each)));
  options.push(mount(given, "/given"));
  if (system !== null) options.push(mount(realpathSync(system), "/system"));
  options.push(`--workdir=${placeOf(work)}`);
  return { options, command: [system === null ? DEBIAN : "/system", input === null ? "/dev/null" : "/given/input", linesOf(peers.map((peer, index) => ({ ...peer, files: peer.files.map((_, i) => `/given/peer${index}-${i}`) }))), path, join(placeOf(folder), basename(real))] };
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
const mount = (from: string, to: string) => `--mount=${["type=bind", `source=${from}`, `target=${to}`, "readonly"].map((part) => (/[",]/.test(part) ? `"${part.replaceAll('"', '""')}"` : part)).join(",")}`;

function start(command: string, onOutput: QemuProgram["onOutput"]): Connected {
  const { process, ...connected } = runCommand(command, onOutput);
  return { ...connected, ...(onOutput && { recorded: connected.ended }), interrupt: () => process.kill("SIGINT") };
}

/** Another one when a file of it changes. */
export async function imageName(): Promise<string> {
  const hash = new Bun.CryptoHasher("sha256");
  const patches = [...new Bun.Glob("patches/*.patch").scanSync(import.meta.dir)].sort();
  for (const file of ["Dockerfile", ...patches, "relay.c", "start.sh", "talk.c"]) hash.update(await Bun.file(join(import.meta.dir, file)).bytes());
  return `gander-qemu:${hash.digest("hex").slice(0, 12)}`;
}

/** "noAnswer": Docker is there, but its server is stuck, and would keep gander waiting forever. */
export async function findImage(container: string, image: string, seconds = ANSWER_SECONDS): Promise<"found" | "missing" | "noAnswer"> {
  const asked = Bun.spawn([container, "image", "inspect", image], { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: seconds * 1000, killSignal: "SIGKILL" });
  const code = await asked.exited;
  return code === 0 ? "found" : asked.signalCode === "SIGKILL" ? "noAnswer" : "missing";
}

/** For the tests that need QEMU. */
export async function hasImage(): Promise<boolean> {
  const docker = Bun.which("docker");
  return docker !== null && (await findImage(docker, await imageName())) === "found";
}

/** Builds the image the first time, and again when its files change. */
async function prepareImage(container: string, say: (text: string) => void): Promise<string | { problem: string }> {
  const image = await imageName();
  const found = await findImage(container, image);
  if (found === "noAnswer") return { problem: `${container} does not answer after ${ANSWER_SECONDS} seconds. Look if it works with: ${basename(container)} ps` };
  if (found === "found") return image;
  say("Building the image with QEMU. This happens only once, and takes a minute or two");
  const built = await Bun.$`${container} build -t ${image} ${import.meta.dir}`.quiet().nothrow();
  return built.exitCode === 0 ? image : { problem: `${container} cannot build the image with QEMU: ${built.stderr.toString().trim().split("\n").slice(-3).join(" ")}` };
}
