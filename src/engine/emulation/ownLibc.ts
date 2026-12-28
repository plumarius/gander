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

/** In the one for programs of glibc, `glibc_rand` is what they get as `rand`. */
const OF_GLIBC = /^glibc_/;
/** They need another thread, and a program that gets an error would go on in a way that no real one does. */
const NEED_THREADS = new Set(["pthread_create", "thrd_create"]);

const loaded = new Map<LibcKind, Promise<OwnLibc>>();

/** `program`: the one that uses it. */
export function loadLibc(program: Image): Promise<OwnLibc> {
  const isOfMusl = elfOf(program)?.interpreter?.includes("musl") || program.libraries.some((name) => name === "libc.so" || name.startsWith("libc.musl"));
  const kind = isOfMusl ? "musl" : "glibc";
  let libc = loaded.get(kind);
  if (!libc) loaded.set(kind, (libc = load(kind)));
  return libc;
}

async function load(kind: LibcKind): Promise<OwnLibc> {
  const bytes = await readLibc(kind);
  const result = loadImage(bytes);
  if (result.kind !== "loaded") throw new Error(result.reason);
  const { image } = result;
  const functions = image.symbols.filter(({ name, kind }) => kind === "function" && !NEED_THREADS.has(name)).map(({ name, address }) => [name, address] as const);
  return {
    image, memory: new Memory(image, bytes),
    functions: new Map([...functions, ...functions.filter(([name]) => OF_GLIBC.test(name)).map(([name, address]) => [name.replace(OF_GLIBC, ""), address] as const)]),
    data: new Map(image.symbols.filter(({ kind }) => kind === "data").map(({ name, address, size }) => [name, { address, size }])),
  };
}
