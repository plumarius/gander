import { writeFileSync } from "node:fs";
import type { OpenImage } from "../../engine/index.ts";
import { type Address, hex } from "../../shared/index.ts";
import type { Row } from "../output.ts";
import type { Problem } from "./command.ts";

/** Bytes that are all in one mapping. */
export interface MemoryPart { at: Address; size: number }

/** Writes memory in a file, as the program has it when it starts. `parts`: one after the other, and at least one. `asked`: how many bytes the user wants. */
export function saveBytes({ memory, relocations }: OpenImage, path: string, parts: readonly MemoryPart[], asked: number): Row[] | Problem {
  const bytes = Buffer.concat(parts.map(({ at, size }) => memory.readLoaded(at, size)));
  try {
    writeFileSync(path, bytes);
  } catch (error) {
    return { problem: `gander cannot write ${path}: ${(error as Error).message}` };
  }
  const unknown = parts.flatMap(({ at, size }) => relocations.ofLoader(at, size)).filter(({ isDone }) => !isDone);
  return [{
    file: path, address: hex(parts[0]!.at), size: bytes.length,
    inFile: parts.reduce((sum, { at, size }) => sum + memory.read(at, size).length, 0),
    notes: [
      ...(bytes.length < asked ? [`the memory ends after ${bytes.length} of the ${asked} bytes`] : []),
      ...(unknown.length > 0 ? [`the loader also writes at ${unknown.length} ${unknown.length === 1 ? "place" : "places"} of them, and gander does not know what: the first one is ${hex(unknown[0]!.address)}. The command relocations shows them`] : []),
    ],
  }];
}
