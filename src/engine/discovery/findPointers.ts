import { findDataParts, type Image } from "../../loaders/index.ts";
import { address } from "../../shared/index.ts";
import type { Code } from "../code/code.ts";
import type { Memory } from "../memory.ts";
import { isEndOfText } from "./endOfText.ts";
import type { StubFinder } from "./stubs.ts";

const POINTER_SIZE = 8;

/** Numbers in the data that can be addresses of code, as positions. */
export interface Pointers {
  /** The code there looks like the start of a function, or is a stub. */
  likely: number[];
  /** Few of the others are functions, except in a program whose compiler did not align all of them. */
  others: number[];
}

/** An image that the system never moves has no list of its pointers to code, so this looks for them. In the others there is nothing to find. */
export function findPointers(code: Code, memory: Memory, stubs: StubFinder, image: Image): Pointers {
  if (!image.fixedAddress) return { likely: [], others: [] };
  // Before the system writes the address of a function in a slot, the slot can lead back to the middle of its stub.
  const slots = new Set([...image.imports.flatMap((entry) => entry.slots), ...image.choices.map(({ slot }) => slot)]);
  const likely = new Set<number>();
  const others = new Set<number>();
  for (const { address: start, source } of findDataParts(image)) {
    const bytes = memory.read(start, Number(source.size));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let at = Number(-start & 7n); at + POINTER_SIZE <= bytes.length; at += POINTER_SIZE) {
      // Programs use only the low 47 bits. This check is much faster than reading a bigint.
      if (view.getUint32(at + 4, true) > 0x7fff) continue;
      const to = address(view.getBigUint64(at, true));
      if (code.isData(to) || slots.has(address(start + BigInt(at)))) continue;
      if (code.looksLikeFunction(to) || stubs.startsStub(to)) likely.add(code.positionOf(to)!);
      else if (!isEndOfText(bytes, at)) others.add(code.positionOf(to)!);
    }
  }
  return { likely: [...likely], others: [...others] };
}
