import { readLibc } from "../../emulator/index.ts";
import { type Image, loadImage } from "../../loaders/index.ts";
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
/** They need another thread, and a program that gets an error would go on in a way that no real one does. */
const NEED_THREADS = new Set(["pthread_create", "thrd_create"]);

let loaded: Promise<Record<"musl" | "glibc", OwnLibc>> | undefined;

/** `program`: the one that uses it. */
export async function loadLibc({ details: { elf } }: Pick<Image, "details">): Promise<OwnLibc> {
  const isOfMusl = elf.interpreter?.includes("musl") || elf.needed.some((name) => name === "libc.so" || name.startsWith("libc.musl"));
  return (await (loaded ??= load()))[isOfMusl ? "musl" : "glibc"];
}

async function load(): Promise<Record<"musl" | "glibc", OwnLibc>> {
  const bytes = await readLibc();
  const result = loadImage(bytes);
  if (result.kind !== "loaded") throw new Error(result.reason);
  const { image } = result;
  const named = (wanted: string) => image.symbols.filter(({ kind }) => kind === wanted).map(({ name, address, size }) => [name, { address, size }] as const);
  const all = named("function").map(([name, { address }]) => [name, address] as const).filter(([name]) => !NEED_THREADS.has(name));
  const [ofGlibc, ofMusl] = [all.filter(([name]) => OF_GLIBC.test(name)), all.filter(([name]) => !OF_GLIBC.test(name))];
  const libc = { image, memory: new Memory(image, bytes), data: new Map(named("data")) };
  return {
    musl: { ...libc, functions: new Map(ofMusl) },
    glibc: { ...libc, functions: new Map([...ofMusl, ...ofGlibc.map(([name, address]) => [name.replace(OF_GLIBC, ""), address] as const)]) },
  };
}
