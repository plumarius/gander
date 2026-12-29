import type { DebugFunction, DebugInfo, Image, Import } from "../../loaders/index.ts";
import { findLibcImports } from "./libc.ts";
import { readSystemLibraries } from "./windows.ts";

/** The functions that come with a system, as its headers declare them. */
export interface LibraryFunctions {
  ofImport(imported: Import): DebugFunction | null;
  /** The one of a library that is the program itself, or a part of it. */
  named(name: string): DebugFunction | null;
  /** The program is one of these libraries, so its own functions with these names are these. */
  isProgram(): boolean;
}

/** What other names of a function have before it, as in `__isoc99_sscanf` and `__newlocale`. */
const LIBC_PREFIX = /^__(?:isoc(?:99|23)_|(?=\w+(?:_l|locale)$))/;
/** `_o_rand` is the `rand` of `ucrtbase.dll` for the libraries of Windows. */
const CRT_PREFIX = /^_o_/;

export function findLibraryFunctions({ platform, imports, ownName }: Pick<Image, "platform" | "imports" | "ownName">, types: DebugInfo): LibraryFunctions {
  // Many commands never ask for one.
  let byName: Map<string, DebugFunction> | undefined;
  const get = (name: string) => (byName ??= new Map(types.functions.map((entry) => [entry.name!, entry]))).get(name);
  if (platform.system !== "windows") {
    const isFromLibc = findLibcImports(imports);
    const named = (name: string) => get(name) ?? get(name.replace(LIBC_PREFIX, "")) ?? null;
    return { named, ofImport: (imported) => (isFromLibc(imported) ? named(imported.name) : null), isProgram: () => false };
  }
  const isOfSystem = readSystemLibraries(types);
  // A function of the kernel has two names, and only one of them is in the headers.
  const otherName = (name: string) => name.replace(CRT_PREFIX, "").replace(/^(?:Nt|Zw)(?=[A-Z])/, (prefix) => (prefix === "Nt" ? "Zw" : "Nt"));
  const named = (name: string) => get(name) ?? get(otherName(name)) ?? null;
  return {
    named, isProgram: () => ownName !== null && isOfSystem(ownName),
    // One that the program asks for by its number has its real name only there.
    ofImport: ({ name, sourceName, from }) => (from.kind === "library" && isOfSystem(from.library) ? named(name.startsWith("#") ? sourceName : name) : null),
  };
}
