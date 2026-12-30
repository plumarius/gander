import type { Target } from "../../debugger/index.ts";
import { callsNamed } from "./pathCalls.ts";

/** What the user says about the system that the program sees. */
export interface GivenSystem {
  /** The results of functions and of system calls, by their name. */
  results?: ReadonlyMap<string, bigint>;
  /** What the function reads from the standard input. */
  input?: Uint8Array | null;
  /** What the program finds when it opens a file, by the paths of the files. A path without its first `/` is the same. */
  disk?: ReadonlyMap<string, Uint8Array>;
}

/** Tells the emulator what its Linux answers. */
export async function giveSystem({ emulator }: Target, { results = new Map(), input = null, disk = new Map() }: GivenSystem): Promise<void> {
  if (input) await emulator.setInput(input);
  for (const [path, bytes] of disk) await emulator.setFile(path, bytes);
  for (const [name, result] of results) for (const call of callsNamed(name)) await emulator.setResult(call, result);
}
