import { readdir, readlink, stat } from "node:fs/promises";
import { release } from "node:os";
import { dirname, join } from "node:path";
import { installOnLinux } from "../../shared/index.ts";
import type { Inside } from "./startQemu.ts";

/** The files of the image, for Linux without Docker. `tools/qemu/unpack.sh` makes this folder, and a package of gander for Linux has it. */
const UNPACKED = join(import.meta.dir, "unpacked");
/** It has the name of the image that the folder comes from. */
const NAME = "image-name";
/** What the program can fill. The rest is only for the user of the container that can change it. */
const WRITABLE = ["/tmp", "/var/tmp", "/run/lock"];
/** What Docker hides of /proc, and what it makes read-only. They are of the kernel of this computer, and a program of root could change it there. */
const HIDDEN = ["acpi", "asound", "interrupts", "kcore", "keys", "latency_stats", "sched_debug", "scsi", "timer_list", "timer_stats"].map((name) => `/proc/${name}`);
const KERNEL = ["/proc/sys", "/proc/sysrq-trigger", "/proc/irq", "/proc/bus", "/proc/fs"];
const EMPTY = ["/home", "/mnt", "/opt", "/root", "/srv", "/var/cache", "/var/lib", "/var/log", "/var/spool"];
/** As Docker does with its limit of processes. */
export const MAX_PROCESSES = 512;

/** `user`: the one of the program. */
export interface Isolated { inside: Inside; user: User; capabilities: readonly string[]; variables: Readonly<Record<string, string>> }

/** Who the program is. */
export interface User { id: number; group: number }

/**
 * Who a program is, with an absolute path without links. With `sudo gander`, it is still the user who typed it, who can read their own
 * folders. When only root can read the program, it is root, but without what root can do.
 */
export async function userOf(isRoot: boolean, path: string): Promise<User> {
  if (isRoot) return ROOT;
  const caller = callerOfSudo();
  if (caller === null) return { id: process.getuid!(), group: process.getgid!() };
  const [file, folder] = await Promise.all([stat(path), stat(dirname(path))]);
  return (file.uid === 0 && !(file.mode & 0o004)) || (folder.uid === 0 && !(folder.mode & 0o001)) ? ROOT : caller;
}

export const ROOT: User = { id: 0, group: 0 };

/** Who typed `sudo gander`. */
export function callerOfSudo(): User | null {
  const { SUDO_UID, SUDO_GID } = process.env;
  return process.getuid!() === 0 && SUDO_UID && SUDO_GID ? { id: Number(SUDO_UID), group: Number(SUDO_GID) } : null;
}

/** How bubblewrap starts the files of our image here. `hasAllPorts`: any program can have a port under 1024. */
export interface Unpacked { folder: string; hasAllPorts: boolean }

/** `user` and `capabilities`: those of the program. The answer can be why bubblewrap cannot do it. */
export async function findBubblewrap(image: string, user: User, capabilities: readonly string[], folder = UNPACKED): Promise<Unpacked | { problem: string }> {
  if (process.platform !== "linux") return { problem: "it is only for Linux" };
  const name = Bun.file(join(folder, NAME));
  if (!(await name.exists())) return { problem: `there is no ${folder}. On a computer with Docker, tools/qemu/unpack.sh makes it` };
  if ((await name.text()).trim() !== image) return { problem: `${folder} is from another version of gander` };
  if (user.id === 0 && process.getuid!() !== 0) return { problem: "a program with --root needs gander as root there" };
  if (!Bun.which("bwrap")) return { problem: `it is not installed. Install it with: ${installOnLinux("bubblewrap")}` };
  // Many systems do not let every user isolate a program, or only with less, and only a try says it.
  let said = "";
  for (const hasAllPorts of [true, false]) {
    const tried = Bun.spawn([...await inBubblewrap({ folder, hasAllPorts }, { inside: { mounts: [], workdir: "/", command: [] }, user, capabilities, variables: {} }), ...(capabilities.length === 0 ? [] : ["setpriv", "--reuid=1", "--clear-groups"]), "true"], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    said = (await new Response(tried.stderr).text()).trim();
    if ((await tried.exited) === 0) return { folder, hasAllPorts };
  }
  const advice = process.getuid!() === 0 ? `A container needs more permissions for that, and a new Ubuntu needs what ${GUIDE} says`
    : await isStoppedByAppArmor() ? `This system only lets known programs do it. To allow bubblewrap, see ${GUIDE}, or start gander as root` : "Start gander as root, or allow user namespaces";
  return { problem: `it cannot isolate a program here (${said}). ${advice}` };
}

export const GUIDE = "https://github.com/plumarius/gander#run-without-docker";

const isStoppedByAppArmor = async () => (await Bun.file("/proc/sys/kernel/apparmor_restrict_unprivileged_userns").text().catch(() => "0")).trim() === "1";

/**
 * The words that start something in the files of the image with bubblewrap, as Docker does with the image: without network, with its own
 * processes, and with nothing of this computer but what `inside` says.
 */
export async function inBubblewrap({ folder, hasAllPorts }: Unpacked, { inside, user, capabilities, variables }: Isolated): Promise<string[]> {
  const isByRoot = process.getuid!() === 0;
  const bwrap = Bun.which("bwrap")!;
  const words = [bwrap, "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try", "--hostname", "gander", "--new-session", "--die-with-parent", "--as-pid-1", "--cap-drop", "ALL", ...(hasAllPorts ? [] : ["--unshare-net"])];
  if (isByRoot) words.push(...[...(user.id === 0 ? [] : TO_CHANGE_USER), ...capabilities].flatMap((name) => ["--cap-add", `CAP_${name}`]));
  else words.push("--unshare-user", "--uid", String(user.id), "--gid", String(user.group));
  words.push("--ro-bind", join(folder, "usr"), "/usr");
  for (const name of ["bin", "lib", "lib64", "sbin"]) if (await stat(join(folder, "usr", name)).catch(() => null)) words.push("--symlink", `usr/${name}`, `/${name}`);
  words.push("--ro-bind", join(folder, "start.sh"), "/start.sh");
  // Each one alone, so that a program of root can put its own files next to them.
  words.push("--dir", "/etc");
  for (const each of await readdir(join(folder, "etc"), { withFileTypes: true })) {
    const [from, to] = [join(folder, "etc", each.name), `/etc/${each.name}`];
    // bubblewrap would look for the target of a link on this computer.
    words.push(...(each.isSymbolicLink() ? ["--symlink", await readlink(from), to] : ["--ro-bind", from, to]));
  }
  words.push("--proc", "/proc", ...KERNEL.flatMap((each) => ["--ro-bind-try", each, each]), "--dev", "/dev");
  for (const each of HIDDEN) {
    const about = await stat(each).catch(() => null);
    if (about) words.push(...(about.isDirectory() ? ["--tmpfs", each] : ["--ro-bind", "/dev/null", each]));
  }
  words.push(...EMPTY.flatMap((each) => ["--dir", each]), ...WRITABLE.flatMap((each) => ["--tmpfs", each]), "--symlink", "/run", "/var/run", "--symlink", "/run/lock", "/var/lock");
  // A folder goes before those that are inside of it, or it would hide them.
  for (const { from, to } of inside.mounts.toSorted((a, b) => a.to.length - b.to.length)) {
    // It makes those around a private folder private too, and then only their owner, which can be root, could go through them.
    for (let around = dirname(to), at = words.length; around !== "/"; around = dirname(around)) words.splice(at, 0, "--dir", around);
    words.push("--ro-bind", from, to);
  }
  if (user.id !== 0) words.push("--remount-ro", "/");
  words.push("--chdir", inside.workdir, "sh", "-c", `chmod 1777 ${WRITABLE.join(" ")} /dev/shm 2>/dev/null; exec "$@"`, "sh");
  // The variables of the user can have passwords. `env` takes them away, because an old bubblewrap cannot.
  const environment = { PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", HOME: user.id === 0 ? "/root" : "/", HOSTNAME: "gander", ...variables };
  const clean = ["env", "-i", ...Object.entries(environment).map(([name, value]) => `${name}=${value}`)];
  if (!isByRoot) return [...clean, ...(hasAllPorts ? [bwrap, "--unshare-user", "--uid", "0", "--gid", "0", ...WITH_ALL_PORTS] : []), ...words, ...(countsApart() ? ["prlimit", `--nproc=${MAX_PROCESSES}`] : [])];
  if (user.id !== 0) words.push("setpriv", `--reuid=${user.id}`, `--regid=${user.group}`, "--clear-groups", "--inh-caps=-all", "--ambient-caps=-all", "--bounding-set=-all");
  // The system does not count the processes of root for `prlimit`.
  const hasSystemd = await stat("/run/systemd/system").catch(() => null);
  return [...(hasSystemd ? ["systemd-run", "--quiet", "--scope", "-p", `TasksMax=${MAX_PROCESSES}`] : []), ...clean, ...(hasAllPorts ? [bwrap, ...WITH_ALL_PORTS] : []), ...words];
}

/** Before Linux 5.14, the limit also counts all that the user has outside, and a busy user could start nothing. */
const countsApart = () => {
  const [major, minor] = release().split(".").map((part) => parseInt(part, 10));
  return major! > 5 || (major === 5 && minor! >= 14);
};

/** They end with `setpriv`, before the program starts. DAC_READ_SEARCH is for a folder that only the user can open. */
const TO_CHANGE_USER = ["DAC_READ_SEARCH", "SETGID", "SETPCAP", "SETUID"];

/** Makes the network, where a program of any user can have a port such as 80. It is one more bubblewrap, because the one of the program cannot change its network. */
const WITH_ALL_PORTS = [
  "--unshare-net", "--cap-add", "ALL", "--die-with-parent", "--dev-bind", "/", "/",
  "sh", "-c", 'echo 0 >/proc/sys/net/ipv4/ip_unprivileged_port_start; exec "$@"', "sh",
];
