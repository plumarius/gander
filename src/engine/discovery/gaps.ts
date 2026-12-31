import type { Code } from "../code/code.ts";
import type { Walk } from "./walk.ts";

export interface Piece { start: number; end: number }

/** int3, nop and zero. */
const PADDING = new Set([0xcc, 0x90, 0x00]);
/** The start of a nop with more bytes. */
const LONG_NOP = /^(?:66)*(?:2e)?(?:0f1f|90)/;
const MAX_INSTRUCTION = 15;

/** What is between the pieces of code that were reached, inside the places of the file that have code. */
export function findGaps(reached: readonly Piece[], places: readonly Piece[]): Piece[] {
  const sorted = reached.toSorted((a, b) => a.start - b.start);
  const gaps: Piece[] = [];
  let i = 0;
  for (const { start, end } of places) {
    let at = start;
    for (; i < sorted.length && sorted[i]!.start < end; i++) {
      if (sorted[i]!.start > at) gaps.push({ start: at, end: sorted[i]!.start });
      at = Math.max(at, sorted[i]!.end);
    }
    if (at < end) gaps.push({ start: at, end });
  }
  return gaps;
}

/** Most functions of an image do not start at a multiple of 16, so it has no padding between them. */
export function hasNoPadding(functions: readonly number[], code: Code): boolean {
  return functions.filter((start) => code.isAligned(start)).length < functions.length / 2;
}

/**
 * The functions in a gap, one after the other. Other code can also be there, such as a case of a switch that gander does not
 * understand, so a function must start after padding, at a multiple of 16. `isPacked`: the functions of this image have no padding.
 * `walk` gives null when the code at a position cannot be a function.
 */
export function functionsIn({ start, end }: Piece, code: Code, isPacked: boolean, walk: (position: number) => Walk | null): { position: number; walk: Walk }[] {
  const found: { position: number; walk: Walk }[] = [];
  let isAfterFunction = false;
  for (let from = start; from < end;) {
    const at = skipPadding(code, from, end);
    if (at === end) break;
    const canStart: boolean = isPacked || (code.isAligned(at) && (at > from || isAfterFunction));
    const walked: Walk | null = canStart ? walk(at) : null;
    if (walked) found.push({ position: at, walk: walked });
    isAfterFunction = walked !== null;
    from = walked ? walked.ranges.findLast((range) => range.start < end)!.end : nextPadding(code, at, end);
  }
  return found;
}

export function skipPadding(code: Code, from: number, end: number): number {
  let at = from;
  while (at < end) {
    const bytes = code.bytes(at, MAX_INSTRUCTION);
    // Bytes that only start like a nop, such as the last ones of a file that was cut, are not an instruction and have no size.
    const size = PADDING.has(bytes[0]!) ? 1 : LONG_NOP.test(bytes.toHex()) ? code.block(at)[0]!.size : 0;
    if (size === 0) break;
    at += size;
  }
  return at;
}

function nextPadding(code: Code, from: number, end: number): number {
  for (let at = from; at < end;) {
    for (const { offset, size } of code.block(at)) {
      if (skipPadding(code, offset, end) > offset) return offset;
      at = offset + Math.max(size, 1); // bytes that are not an instruction have no size
    }
  }
  return end;
}
