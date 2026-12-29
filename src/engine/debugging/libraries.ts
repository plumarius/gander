import { basename } from "node:path";
import { type CoreModule, readLoadedFile } from "../../loaders/index.ts";
import { address, hex } from "../../shared/index.ts";
import { type FindFile, ModuleFiles } from "../crash/core/moduleFiles.ts";
import type { Names } from "../names.ts";
import { nearNames } from "../nearNames.ts";
import type { Location } from "../project/linkScope.ts";
import type { LibraryStore } from "./libraryStore.ts";

/** Such as `parse+0x12`. */
const PLACE = /^(.+)\+(0x[0-9a-f]+|\d+)$/i;

/** A place in a library that a process has: a function, `parse+0x12`, or an address of the file when `library` is not null. `library`: such as `libc` or `libc.so.6`. null: the first one that has the name. `getLibrary`: gets a file that is not on this computer. `names`: those of the program, for what to try when nothing has the name. */
export async function findLibraryFunction(name: string, library: string | null, libraries: readonly CoreModule[], files: ModuleFiles, getLibrary: (name: string) => Promise<unknown>, names: Names): Promise<Location | { problem: string }> {
  const modules = libraries.filter(({ path }) => library === null || basename(path) === library || basename(path).startsWith(`${library}.`));
  const [, start = name, distance = "0"] = PLACE.exec(name) ?? [];
  const isAddress = library !== null && /^0x[0-9a-f]+$/i.test(start);
  for (const module of modules) {
    if (!files.of(module)) await getLibrary(basename(module.path));
    const file = files.of(module);
    if (file && isAddress) {
      const at = address(BigInt(start) + BigInt(distance));
      if (at < file.start || at - file.start >= module.end - module.start) return { problem: `${basename(module.path)} has nothing at ${hex(at)}` };
      return { path: file.path, address: at };
    }
    const symbol = file?.functionNamed(start);
    if (symbol?.kind === "resolver") return { problem: `${basename(module.path)} has many versions of ${name}, and chooses one for the processor. Stop where the program calls it` };
    if (symbol) return { path: file!.path, address: address(symbol.address + BigInt(distance)) };
  }
  if (library !== null) return { problem: modules.length === 0 ? `the program has no library ${library}` : `there is no function ${name} in ${modules.map(({ path }) => basename(path)).join(", ")}` };
  const others = modules.length === 0 ? "it has no libraries" : `not in ${modules.map(({ path }) => basename(path)).join(", ")}`;
  return { problem: `there is no function ${name} in the program, and ${others}. ${nearNames(names, name)}. An address works too` };
}

/** Keeps a library that the process has, as `readFile` gives it, and gives its path. null: the server does not give it, or it is another file now. */
export async function keepLibrary(module: CoreModule, files: ModuleFiles, store: LibraryStore, readFile: (path: string) => Promise<Uint8Array<ArrayBuffer> | null>): Promise<string | null> {
  const known = store.find(module);
  if (known !== null) {
    if (!files.of(module)) await files.loadAgain(module); // another run kept it after this one looked
    return known;
  }
  const bytes = await readFile(module.path).catch(() => null);
  // The file on the disk can be newer than the one that the process has.
  if (!bytes || readLoadedFile(bytes)?.buildId !== module.buildId) return null;
  const file = await store.keep(module, bytes).catch(() => null); // the disk can be full
  if (file !== null) await files.loadAgain(module);
  return file;
}

/** The files of a process. The file of the program is the one that is open. */
export const filesOf = (path: string, findFile: FindFile, store: LibraryStore) =>
  new ModuleFiles(async (module) => (module.path === path ? path : ((await findFile(module)) ?? store.find(module))));
