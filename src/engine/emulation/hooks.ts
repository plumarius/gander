import type { Target } from "../../debugger/index.ts";
import { type Import, isStatic } from "../../loaders/index.ts";
import { type Address, address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";
import type { EmulatedFile } from "./emulatedFile.ts";
import { importAddress, LIBC } from "./layout.ts";
import type { MissingImport } from "./linker.ts";
import type { OwnLibc } from "./ownLibc.ts";
import { isPathCall } from "./pathCalls.ts";

/** Their real code needs what libc prepares when the program starts, and here nothing starts it. */
const NEED_START = ["malloc", "_malloc_base", "_calloc_base", "_realloc_base", "_free_base", "_msize", "_malloc_dbg", "_calloc_dbg", "_realloc_dbg", "_free_dbg", "_msize_dbg", "calloc", "realloc", "free", "memalign", "aligned_alloc", "posix_memalign", "malloc_usable_size", "__tls_get_addr", "dl_iterate_phdr", "_dl_find_object"];
/** The `longjmp` of Windows walks the stack with functions of the system. Both have to be ours, because each one has its own order in the buffer. */
const JUMPS_OF_WINDOWS = ["setjmp", "_setjmp", "_setjmpex", "__intrinsic_setjmp", "__intrinsic_setjmpex", "longjmp"];

/** What our libc calls so that the emulator does it, when it also has that function: `gander_strlen`. */
const OF_EMULATOR = /^gander_/;

export interface HookQuestion {
  /** The first function that runs, in the file of `open`. */
  start: Address;
  files: readonly EmulatedFile[];
  /** What the program can ask for, in the order of `importAddress`. */
  imports: readonly MissingImport[];
  libc: OwnLibc;
  /** The results that the user gives, by the name of the function. */
  results: ReadonlyMap<string, bigint>;
}

/** Says what happens at each function that does not run its own code. Gives those that are in a file, as if they were imports, by their address in the program. */
export async function placeHooks(open: OpenImage, target: Target, { start, files, imports, libc, results }: HookQuestion): Promise<ReadonlyMap<Address, Import>> {
  const isWindows = open.image.platform.system === "windows";
  const add = (at: Address, { name, realName, from }: MissingImport, isInside: boolean) => {
    const own = libc.functions.get(realName ?? name);
    // The emulator takes the arguments from the registers of Linux, so a program for Windows gets to it through our libc.
    const known = isWindows && (isInside || from.kind === "library") ? undefined : name.replace(OF_EMULATOR, "");
    // The code of a libc asks the system for each file, and `dlopen` looks at the libraries that are here, which only gives the result for those that it does not know.
    const isOfLibc = (isPathCall(name) || name === "dlopen") && !isInside && own !== undefined;
    return target.emulator.addHook(at, { name: known, result: isOfLibc ? undefined : results.get(name), otherwise: own && address(own + LIBC), isInside });
  };
  const replaced = new Map(files.flatMap((file) => {
    // A name that only one library sees is not the one that the user means.
    const found = file.open === open ? [...findOwn(open, start, file.chosen, libc), ...[...functionsNamed(open, results.keys())].filter(([at, { name }]) => !(isPathCall(name) && isStatic(open.image) && callsSystem(open, at)))] : functionsGiven(file.open, new Set([...NEED_START, ...(isWindows ? JUMPS_OF_WINDOWS : []), ...results.keys()]));
    return found.map(([at, entry]) => [file.toProgram(file.chosen.get(at) ?? at), entry] as const);
  }));
  const inFiles = [...replaced].map(async ([at, entry]) => (await add(at, entry, true)) || replaced.delete(at));
  await Promise.all([...inFiles, ...imports.map((entry, i) => entry.kind !== "data" && add(importAddress(i), entry, false))]);
  return replaced;
}

/** The functions with these names that a file gives to the others. */
export const functionsGiven = ({ image }: OpenImage, names: ReadonlySet<string>): [Address, Import][] =>
  image.symbols.filter(({ name, kind, table }) => (kind === "function" || kind === "resolver") && table === "dynamic" && names.has(name)).map(({ name, address }) => [address, asImport(name)]);

/**
 * The functions of a static program that are of its libc. Without `start` and the ones that work with it, because then the user wants to see the real ones.
 * The code that a program chooses for the processor, such as a fast `strlen`, reads more than it needs, which would look like a bug.
 */
function findOwn(open: OpenImage, start: Address, chosen: ReadonlyMap<Address, Address>, libc: OwnLibc): Map<Address, Import> {
  const memory = functionsNamed(open, NEED_START);
  // The same function can also have names that only its own libc uses, such as `__libc_memmove`.
  const names = new Map(open.image.symbols.filter(({ name, address }) => chosen.has(address) && address !== start && libc.functions.has(name)).map(({ address, name }) => [chosen.get(address)!, asImport(name)]));
  names.delete(start);
  return new Map([...names, ...(memory.has(start) ? [] : memory)]);
}

/** The functions with code in the file that have these names. */
export function functionsNamed(open: OpenImage, names: Iterable<string>): Map<Address, Import> {
  const found = new Map<Address, Import>();
  for (const name of names) {
    for (const at of open.names.find(name)) {
      if (open.functions.startOf(at) === at && open.functions.at(at)?.kind === "code") found.set(at, asImport(name)); // the stub of an import has its name
    }
  }
  return found;
}

const SYSTEM_CALL = Buffer.from([0x0f, 0x05]);

/** The function asks the system itself, or in a function that it calls, as the ones of a libc do. */
function callsSystem({ functions, memory }: OpenImage, at: Address): boolean {
  const has = (start: Address) => {
    const entry = functions.at(start);
    return entry?.kind === "code" && entry.ranges.some((range) => Buffer.from(memory.read(range.address, range.size)).includes(SYSTEM_CALL));
  };
  const entry = functions.at(at);
  return has(at) || (entry?.kind === "code" && entry.calls.some(({ to }) => to.kind === "function" && has(to.address)));
}

const asImport = (name: string): Import => ({ name, sourceName: name, kind: "function", optional: false, from: { kind: "any" }, slots: [] });
