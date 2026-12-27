import { address } from "../../shared/index.ts";
import type { ThreadData, ThreadSlot } from "../image/threadData.ts";
import type { ElfRelocation } from "./details.ts";
import { type Segment, SegmentType } from "./segments.ts";
import { type ElfSymbol, isShareable, isUndefined } from "./symbols.ts";

/** The relocations of x86-64 for thread variables: the number of the image, the offset in it, and the distance from `fs`. */
const KINDS: ReadonlyMap<number, ThreadSlot["kind"]> = new Map([[16, "image"], [17, "offset"], [18, "distance"]]);

export function readThreadData(segments: readonly Segment[]): ThreadData | null {
  const segment = segments.find(({ type }) => type === SegmentType.threadData);
  if (!segment) return null;
  const { address: start, memorySize: size, fileSize, alignment } = segment;
  // The copy has the same place inside of its alignment as in the image, and it ends at `fs` or before.
  const distance = size + (BigInt.asUintN(64, -start - size) & (alignment > 0n ? alignment - 1n : 0n));
  return { start: address(start), initialized: fileSize < size ? fileSize : size, size, distance };
}

export function describeThreadSlots(symbols: readonly ElfSymbol[], relocations: readonly ElfRelocation[]): ThreadSlot[] {
  return relocations.flatMap(({ address: slot, type, symbol: index, addend }): ThreadSlot[] => {
    const kind = KINDS.get(type);
    if (!kind) return [];
    const symbol = index === 0 ? undefined : symbols[index];
    const isShared = symbol !== undefined && (isUndefined(symbol) || isShareable(symbol));
    return [{ slot, kind, offset: (isShared ? 0n : (symbol?.value ?? 0n)) + addend, name: isShared ? symbol.name : null }];
  });
}
