import { join } from "node:path";
import { type Isolated, MAX_PROCESSES } from "./bubblewrap.ts";

const FOLDER = join(import.meta.dir, "machine");
/** What `tools/qemu/machine.ts` makes, and the package of gander for macOS has: the program, the kernel, the disk, and the name of the machine that they are. */
const BUILT = Bun.env.GANDER_MACHINE ?? join(FOLDER, "built");
export const PARTS = { program: "gander-machine", kernel: "kernel", disk: "disk", name: "name" } as const;

const PUBLISHED = "ghcr.io/plumarius/gander-machine";

/** Where CI publishes the machine. Another one when a file of it changes, or `image`, the one of QEMU, whose files it has. */
export async function machineName(image: string): Promise<string> {
  const hash = new Bun.CryptoHasher("sha256").update(image);
  for (const file of ["Dockerfile", "gander-machine.entitlements", "init.c", "linux.config", "machine.swift"]) hash.update(await Bun.file(join(FOLDER, file)).bytes());
  return `${PUBLISHED}:${hash.digest("hex").slice(0, 12)}`;
}

/** The program that starts the machine. */
export interface Machine { machine: string }

/** The answer can be why this computer cannot start the machine. */
export async function findMachine(image: string, built = BUILT): Promise<Machine | { problem: string }> {
  if (process.platform !== "darwin" || process.arch !== "arm64") return { problem: "it is only for a Mac with Apple silicon" };
  const name = Bun.file(join(built, PARTS.name));
  if (!(await name.exists())) return { problem: `there is no ${built}. When gander runs from its source, this makes it: bun tools/qemu/machine.ts` };
  if ((await name.text()).trim() !== (await machineName(image))) return { problem: `${built} is from another version of gander. This makes it again: bun tools/qemu/machine.ts` };
  // The machine would read the folders as root, and give the program files that its user cannot read.
  if (process.getuid!() === 0) return { problem: "it does not work with sudo" };
  const machine = join(built, PARTS.program);
  const tried = Bun.spawn([machine, "check"], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const said = (await new Response(tried.stderr).text()).trim();
  return (await tried.exited) === 0 ? { machine } : { problem: said };
}

/** The words that run `start.sh` in the machine. */
export function inMachine({ machine }: Machine, { inside, user, capabilities, variables }: Isolated): string[] {
  return [
    machine, "run", "--user", `${user.id}:${user.group}`, "--processes", String(MAX_PROCESSES), "--folder", inside.workdir,
    // A folder goes before those that are inside of it, or it would hide them.
    ...inside.mounts.toSorted((a, b) => a.to.length - b.to.length).flatMap(({ from, to }) => ["--share", from, to]),
    ...capabilities.flatMap((name) => ["--capability", name]), ...Object.entries(variables).flatMap(([name, value]) => ["--variable", `${name}=${value}`]), "--",
  ];
}
