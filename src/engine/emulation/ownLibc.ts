import { readLibc } from "../../emulator/index.ts";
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

/** The program expects other results or structs than those of musl, and then `rand` is `glibc_rand`. */
const OF_GLIBC = /^glibc_/;
/** Those of the C library and the system of Windows, which take their arguments in other registers. A program for Windows can use no other. */
const OF_WINDOWS = /^windows_/;
/** They need another thread, and a program that gets an error would go on in a way that no real one does. */
const NEED_THREADS = new Set(["pthread_create", "thrd_create"]);

let loaded: ReturnType<typeof load> | undefined;

/** `program`: the one that uses it. */
export async function loadLibc(program: Image): Promise<OwnLibc> {
  if (program.platform.system === "windows") return (await (loaded ??= load())).windows;
  const isOfMusl = elfOf(program)?.interpreter?.includes("musl") || program.libraries.some((name) => name === "libc.so" || name.startsWith("libc.musl"));
  return (await (loaded ??= load()))[isOfMusl ? "musl" : "glibc"];
}

async function load(): Promise<Record<"musl" | "glibc" | "windows", OwnLibc>> {
  const bytes = await readLibc();
  const result = loadImage(bytes);
  if (result.kind !== "loaded") throw new Error(result.reason);
  const { image } = result;
  const named = (wanted: string) => image.symbols.filter(({ kind }) => kind === wanted).map(({ name, address, size }) => [name, { address, size }] as const);
  const all = named("function").map(([name, { address }]) => [name, address] as const).filter(([name]) => !NEED_THREADS.has(name));
  const [ofGlibc, ofWindows] = [OF_GLIBC, OF_WINDOWS].map((prefix) => all.flatMap(([name, address]) => (prefix.test(name) ? [[name.replace(prefix, ""), address] as const] : [])));
  const ofMusl = all.filter(([name]) => !OF_GLIBC.test(name) && !OF_WINDOWS.test(name));
  const data = new Map(named("data"));
  const libc = { image, memory: new Memory(image, bytes), data };
  return {
    musl: { ...libc, functions: new Map(ofMusl) },
    glibc: { ...libc, functions: new Map([...ofMusl, ...ofGlibc!]) },
    // The DLLs of Windows itself ask for `_o_malloc`.
    windows: { ...libc, functions: new Map(ofWindows!.flatMap(([name, address]) => [[name, address], [`_o_${name}`, address]])), data: new Map([...data].filter(([name]) => name === THREAD_NAME || name === FILES_NAME)) },
  };
}
