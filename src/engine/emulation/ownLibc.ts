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

let loaded: Promise<OwnLibc> | undefined;

export const loadLibc = (): Promise<OwnLibc> => (loaded ??= load());

async function load(): Promise<OwnLibc> {
  const bytes = await readLibc();
  const result = loadImage(bytes);
  if (result.kind !== "loaded") throw new Error(result.reason);
  const { image } = result;
  const named = (wanted: string) => image.symbols.filter(({ kind }) => kind === wanted).map(({ name, address, size }) => [name, { address, size }] as const);
  return { image, memory: new Memory(image, bytes), functions: new Map(named("function").map(([name, { address }]) => [name, address])), data: new Map(named("data")) };
}
