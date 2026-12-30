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
}

/** What the libc keeps about its thread, with the first values. */
export const THREAD_NAME = "gander_thread";
/** Where the libc finds the list of the files in the memory: its address, and how many there are. */
export const FILES_NAME = "gander_files";
/** The same for the functions that a program for Windows can look for, and the names of those that it looked for and nobody has. */
export const FUNCTIONS_NAME = "gander_functions";
export const ASKED_NAME = "gander_asked";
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
  if (kind === "windows") {
    return {
      ...libc,
      // The DLLs of Windows itself ask for `_o_malloc`.
      functions: new Map(without(OF_WINDOWS).flatMap(([name, address]) => [[name, address], [`_o_${name}`, address]])),
      data: new Map(data.filter(([name]) => OF_GANDER.test(name))),
    };
  }
  return { ...libc, functions: new Map([...functions.filter(([name]) => !OF_WINDOWS.test(name)), ...without(OF_GLIBC)]), data: new Map(data) };
}
