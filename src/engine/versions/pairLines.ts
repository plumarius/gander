import type { Address } from "../../shared/index.ts";
import { createListing, type ListingRow } from "../listing/listing.ts";
import type { OpenImage } from "../openImage.ts";
import { alignCode } from "./alignCode.ts";
import { type CodeShape, RUN } from "./codeShape.ts";
import { textWithoutField } from "./fields.ts";
import { renamedLines, textWithoutRegisters } from "./registers.ts";
import { movedSlots, slotOf, textWithoutSlot } from "./stackSlots.ts";
import type { Targets } from "./targets.ts";

export type Instruction = Extract<ListingRow, { kind: "instruction" }>;

/** The lines of a function in two versions. */
export interface PairedLines {
  before: readonly Instruction[];
  after: readonly Instruction[];
  /** The line of the new version for each old one. -1: it is gone. */
  places: Int32Array;
  /** The old lines of blocks that are the same in another place. */
  inMovedBlock: ReadonlySet<number>;
  /** The old lines that are still there but go to another place, or use something else. */
  changed: ReadonlySet<number>;
  /** The old lines that only use another register for the same value. */
  renamed: ReadonlySet<number>;
  /** The places of the stack that only moved, as distances from the return address. */
  slots: ReadonlyMap<number, number>;
}

/** Finds each line of a function in the new version. Both `changes` and the diff of a function count with it. */
export function pairLines(old: OpenImage, next: OpenImage, targets: Targets, from: Address, to: Address, one: CodeShape, other: CodeShape): PairedLines {
  const [before, after] = [instructionsOf(old, from), instructionsOf(next, to)];
  const places = alignCode(one, other);
  fillGaps(places, before, after, one.hashes, other.hashes);
  const inMovedBlock = findMovedBlocks(places, one.hashes, other.hashes);
  const slots = movedSlots(places, before, after);
  const changed = new Set(targets.moved(one, other, places).map(({ index }) => index));
  const goesToTheSame = jumpCheck(places, one, other);
  const isSameSlot = (index: number) => {
    const slot = slotOf(before[index]!);
    return slot !== null && slots.get(slot) === slotOf(after[places[index]!]!);
  };
  const renamed = renamedLines(places, before, after, one, other, (index) => {
    const [row, now] = [before[index]!, after[places[index]!]!];
    return slotOf(row) === null ? textOf(row) === textOf(now) : isSameSlot(index) && alikeText(row) === alikeText(now);
  }, next.code.calls);
  places.forEach((place, index) => {
    if (place < 0) return;
    const isSame = one.hashes[index] === other.hashes[place] || renamed.has(index) || (isSameSlot(index) && textWithoutSlot(before[index]!) === textWithoutSlot(after[place]!));
    if (!isSame || !goesToTheSame(index)) changed.add(index);
  });
  return { before, after, places, inMovedBlock, changed, renamed, slots };
}

const textOf = ({ text: { mnemonic, operands } }: Instruction) => textWithoutRegisters(`${mnemonic} ${operands}`);
/** Without the registers and without the place of the stack. */
const alikeText = (row: Instruction) => {
  const text = textWithoutSlot(row);
  return text === null ? textOf(row) : textWithoutRegisters(text);
};

const instructionsOf = (open: OpenImage, at: Address) => createListing(open, open.functions.at(at)!).filter((row) => row.kind === "instruction");

/** Says if a jump goes to the line that is the same in the new version. When that line is new or gone, its own sign says it. */
function jumpCheck(places: Int32Array, one: CodeShape, other: CodeShape): (index: number) => boolean {
  const known = new Set(places);
  const isSame = (target: number, now: number) => {
    if (target < 0 || now < 0) return true;
    if (places[target]! >= 0) return places[target] === now;
    return !known.has(now) || places.subarray(target).find((place) => place >= 0) === now;
  };
  return (index) => {
    const [targets, now] = [one.jumps.get(index) ?? [], other.jumps.get(places[index]!) ?? []];
    return targets.length === now.length && targets.every((target, i) => isSame(target, now[i]!));
  };
}

/** Pairs the equal blocks that `fillGaps` cannot, because they are not in order: a compiler puts blocks in another place. */
function findMovedBlocks(places: Int32Array, a: Uint32Array, b: Uint32Array): Set<number> {
  const known = new Set(places);
  const freeOld = (i: number) => i < a.length && places[i]! < 0;
  const freeNew = (j: number) => j < b.length && !known.has(j);
  const [first, second] = [uniqueRuns(a, freeOld), uniqueRuns(b, freeNew)];
  const found = new Set<number>();
  for (const [run, start] of first) {
    const to = second.get(run) ?? -1;
    if (start < 0 || to < 0) continue;
    for (const step of [1, -1]) for (let i = start + (step < 0 ? -1 : 0), j = to + i - start; i >= 0 && j >= 0 && freeOld(i) && freeNew(j) && a[i] === b[j]; i += step, j += step) {
      places[i] = j;
      known.add(j);
      found.add(i);
    }
  }
  return found;
}

/** The start of each run of lines that are free. -1: it is there more than once. */
function uniqueRuns(hashes: Uint32Array, isFree: (index: number) => boolean): Map<string, number> {
  const found = new Map<string, number>();
  for (let i = 0; i + RUN <= hashes.length; i++) {
    if (!Array.from({ length: RUN }, (_, step) => i + step).every(isFree)) continue;
    const run = hashes.subarray(i, i + RUN).join();
    found.set(run, found.has(run) ? -1 : i);
  }
  return found;
}

/** More steps than this take too long, and the lines are then all old or all new. */
const MAX_STEPS = 4_000_000;

/** Pairs the lines between those that `alignCode` found, which only sees runs of equal ones. */
function fillGaps(places: Int32Array, before: readonly Instruction[], after: readonly Instruction[], oldHashes: Uint32Array, nextHashes: Uint32Array): void {
  let [start, startNext] = [0, 0];
  for (let end = 0; end <= places.length; end++) {
    const endNext = end === places.length ? after.length : places[end]!;
    if (endNext < 0) continue;
    pairGap(places, start, end, startNext, endNext, before, after, oldHashes, nextHashes);
    [start, startNext] = [end + 1, endNext + 1];
  }
}

/** The longest list of pairs in order. An equal line is better than one that only has another place of the stack, that one is better than one with other registers, and all are better than another field. */
function pairGap(places: Int32Array, start: number, end: number, startNext: number, endNext: number, before: readonly Instruction[], after: readonly Instruction[], oldHashes: Uint32Array, nextHashes: Uint32Array): void {
  const [height, width] = [end - start, endNext - startNext];
  if (height === 0 || width === 0 || height * width > MAX_STEPS) return;
  const [oldTexts, nextTexts] = [before.slice(start, end).map(textWithoutSlot), after.slice(startNext, endNext).map(textWithoutSlot)];
  const [oldAlike, nextAlike] = [before.slice(start, end).map(alikeText), after.slice(startNext, endNext).map(alikeText)];
  const [oldFields, nextFields] = [before.slice(start, end).map(textWithoutField), after.slice(startNext, endNext).map(textWithoutField)];
  const isEqual = (one: string | null, other: string | null) => one !== null && one === other;
  const worth = (i: number, j: number) => (oldHashes[start + i] === nextHashes[startNext + j] ? 300 : isEqual(oldTexts[i]!, nextTexts[j]!) ? 200 : oldAlike[i] === nextAlike[j] ? 100 : isEqual(oldFields[i]!, nextFields[j]!) ? 1 : 0);
  const row = width + 1;
  const best = new Int32Array((height + 1) * row);
  for (let i = height - 1; i >= 0; i--) for (let j = width - 1; j >= 0; j--) {
    const pair = worth(i, j);
    best[i * row + j] = Math.max(best[(i + 1) * row + j]!, best[i * row + j + 1]!, pair > 0 ? pair + best[(i + 1) * row + j + 1]! : 0);
  }
  for (let i = 0, j = 0; i < height && j < width;) {
    const [here, pair] = [best[i * row + j]!, worth(i, j)];
    if (pair > 0 && here === pair + best[(i + 1) * row + j + 1]!) places[start + i++] = startNext + j++;
    else if (here === best[(i + 1) * row + j]) i++;
    else j++;
  }
}
