import { basename, dirname, join, resolve } from "node:path";
import type { QemuProgram } from "../../debugger/index.ts";
import { elfOf, type Image } from "../../loaders/index.ts";
import { LinkScope } from "../project/linkScope.ts";
import { OF_SYSTEM } from "../project/ofSystem.ts";
import { resolveInside } from "../project/resolveInside.ts";
import { userFolders } from "../storage/folders.ts";

/** The program of an image, for QEMU. `places`: where its libraries can be. The first one that has the loader of the program is its system, or the first one that is inside of such a folder, as `rootfs/lib` is. */
export async function qemuProgram(image: Image, path: string, places: readonly string[], { words = "", input = null, variables = [], peers = [], isRoot = false, record = null, results = null, onOutput = null }: Partial<Pick<QemuProgram, "words" | "input" | "variables" | "peers" | "isRoot" | "record" | "results" | "onOutput">> = {}): Promise<QemuProgram> {
  const interpreter = elfOf(image)?.interpreter ?? null;
  const system = interpreter === null ? await firstWith(places, OF_A_SYSTEM) : await firstWith(places, [interpreter]) ?? await systemAround(places, interpreter);
  return { path: resolve(path), words, input: input && resolve(input), variables, peers: peers.map((peer) => ({ ...peer, files: peer.files.map((file) => resolve(file)) })), isRoot, loader: interpreter, system: system === undefined ? null : resolve(system), libraries: await librariesOutside(path, places, system), temporary: join(userFolders().cache, "running"), record, results, onOutput };
}

/** The libraries of the program that `libraries` finds and that are not in its system. The loader does not look for them there. */
async function librariesOutside(path: string, places: readonly string[], system: string | undefined): Promise<Map<string, string>> {
  const scope = places.length === 0 ? null : await LinkScope.open(path, places);
  if (scope === null || "problem" in scope) return new Map();
  const root = system === undefined ? null : `${resolve(system)}/`;
  const [, ...libraries] = scope.libraries;
  return new Map(libraries.flatMap((library) => {
    // The loader opens a name with a folder as a path, and it could lead out of the folder of gander.
    if (library.kind !== "found" || OF_SYSTEM.test(library.name) || library.name.includes("/")) return [];
    const file = resolve(library.path);
    return root !== null && file.startsWith(root) ? [] : [[library.name, file]];
  }));
}

/** A static program has no loader, and it still reads files of its system and starts its programs. */
const OF_A_SYSTEM = ["/lib64/ld-linux-x86-64.so.2", "/etc", "/bin"];

async function firstWith(places: readonly string[], signs: readonly string[]): Promise<string | undefined> {
  const has = await Promise.all(places.map(async (place) => (await Promise.all(signs.map((sign) => resolveInside(place, sign)))).some((found) => found !== null)));
  return places[has.indexOf(true)];
}

/** The nearest folder around one of the places that has the loader. It is never the root of this computer, because the program would get the whole disk. */
async function systemAround(places: readonly string[], loader: string): Promise<string | undefined> {
  for (const place of places) {
    for (let folder = dirname(resolve(place)); folder !== "/"; folder = dirname(folder)) {
      if (await resolveInside(folder, loader) === null) continue;
      // In many systems, /lib is a link to /usr/lib, so /usr has the loader too.
      const above = dirname(folder);
      return basename(folder) === "usr" && above !== "/" && await resolveInside(above, loader) !== null ? above : folder;
    }
  }
  return undefined;
}

/** What the user typed: `qemu` with the arguments of the program, or a server. */
export async function readServer(text: string, image: Image, path: string, places: readonly string[]): Promise<string | QemuProgram> {
  const [, words] = /^qemu(?:\s+(.*))?$/s.exec(text.trim()) ?? [];
  return /^qemu(\s|$)/.test(text.trim()) ? qemuProgram(image, path, places, { words }) : text;
}
