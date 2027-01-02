import { type LibcKind, readLibc } from "../../emulator/index.ts";
import { elfOf, type Image, loadImage } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import { Memory } from "../memory.ts";

/** The libc of gander, whose real code runs when the program calls a function that nobody else has. */
export interface OwnLibc {
  image: Image;
  memory: Memory;
  functions: ReadonlyMap<string, Address>;
  data: ReadonlyMap<string, { address: Address; size: bigint }>;
  /** What a program can find by its name while it runs, when no file here has it. */
  names: { functions: readonly string[]; variables: readonly string[] };
}

/** What the libc keeps about its thread, with the first values. */
export const THREAD_NAME = "gander_thread";
/** Where the libc finds the list of the files in the memory: its address, and how many there are. */
export const FILES_NAME = "gander_files";
/** The same for what a program can look for by its name while it runs, and the names that one for Windows looked for and nobody has. */
export const FUNCTIONS_NAME = "gander_functions";
export const ASKED_NAME = "gander_asked";
/** Whether the user gave a result for `dlopen`, and which one. The libc only uses it for a file that is not here. */
export const OPENED_NAME = "gander_opened";
/** What a function of the libc calls when gander does not know its answer. */
export const UNKNOWN_NAME = "gander_unknown";
/** The last instruction of `longjmp`. */
export const JUMP_NAME = "gander_jump";

/** In the one for programs of glibc, `glibc_rand` is what they get as `rand`. */
const OF_GLIBC = /^glibc_/;
/** Those of the C library and the system of Windows, which take their arguments in other registers. A program for Windows can use no other. */
const OF_WINDOWS = /^windows_/;
/** A program for Windows cannot see the variables of our libc, and gander can. */
const OF_GANDER = /^gander_/;
/** They need another thread, and a program that gets an error would go on in a way that no real one does. */
const NEED_THREADS = new Set(["pthread_create", "thrd_create"]);
/** What each Linux has and our libc does not: the emulator does the first ones itself, and the program stops when it calls one of the others. */
const NOT_OURS = [
  "malloc", "calloc", "realloc", "free", "memalign", "aligned_alloc", "posix_memalign", "malloc_usable_size",
  "abort", "exit", "_Exit", "quick_exit", "__assert_fail", "__stack_chk_fail", "__chk_fail", ...NEED_THREADS,
];
/** The names that only gander uses. */
const INSIDE = /^(gander|glibc|windows)_/;

/** `libc.so` has the functions for Windows too, because they call the ones of musl. */
type ProgramKind = LibcKind | "windows";

const loaded = new Map<ProgramKind, Promise<OwnLibc>>();

/** `program`: the one that uses it. */
export function loadLibc(program: Image): Promise<OwnLibc> {
  const kind = kindOf(program);
  let libc = loaded.get(kind);
  if (!libc) loaded.set(kind, (libc = load(kind)));
  return libc;
}

function kindOf(program: Image): ProgramKind {
  if (program.platform.system === "windows") return "windows";
  const isOfMusl = elfOf(program)?.interpreter?.includes("musl") || program.libraries.some((name) => name === "libc.so" || name.startsWith("libc.musl"));
  return isOfMusl ? "musl" : "glibc";
}

async function load(kind: ProgramKind): Promise<OwnLibc> {
  const bytes = await readLibc(kind === "glibc" ? "glibc" : "musl");
  const result = loadImage(bytes);
  if (result.kind !== "loaded") throw new Error(result.reason);
  const { image } = result;
  const functions = image.symbols.filter(({ name, kind }) => kind === "function" && !NEED_THREADS.has(name)).map(({ name, address }) => [name, address] as const);
  const data = image.symbols.filter(({ kind }) => kind === "data").map(({ name, address, size }) => [name, { address, size }] as const);
  const without = (prefix: RegExp) => functions.flatMap(([name, address]) => (prefix.test(name) ? [[name.replace(prefix, ""), address] as const] : []));
  const libc = { image, memory: new Memory(image, bytes) };
  const seen = (names: Iterable<string>) => [...names].filter((name) => !INSIDE.test(name));
  if (kind === "windows") {
    // The DLLs of Windows itself ask for `_o_malloc`.
    const ofWindows = new Map(without(OF_WINDOWS).flatMap(([name, address]) => [[name, address], [`_o_${name}`, address]]));
    return { ...libc, functions: ofWindows, data: new Map(data.filter(([name]) => OF_GANDER.test(name))), names: { functions: [...ofWindows.keys()], variables: [] } };
  }
  const ofLinux = new Map([...functions.filter(([name]) => !OF_WINDOWS.test(name)), ...without(OF_GLIBC)]);
  return { ...libc, functions: ofLinux, data: new Map(data), names: { functions: [...seen(ofLinux.keys()), ...NOT_OURS], variables: seen(data.map(([name]) => name)) } };
}
