import type { OpenImage } from "../openImage.ts";
import { type CodeShape, contentOf } from "./codeShape.ts";
import type { Instruction, PairedLines } from "./pairLines.ts";

/** A text that the new version uses in the place of another one. */
export interface OtherText { from: string; to: string }

/**
 * The one text that is another one, when nothing else changed in the function. A program that writes its version in its errors has it in many functions.
 * A number can change too when it goes to the same call as the text, as the line of the source in `log("%s at line %d of %s", why, __LINE__, VERSION)`.
 */
export function onlyText(old: OpenImage, next: OpenImage, one: CodeShape, other: CodeShape, { before, after, places, changed, inMovedBlock, slots }: PairedLines): OtherText | null {
  // A line with another number has no pair, and then the new one is in the same place.
  if (before.length !== after.length || inMovedBlock.size > 0 || [...slots].some(([slot, now]) => slot !== now) || places.some((place, index) => place >= 0 && place !== index)) return null;
  const [used, usedNow] = [one, other].map(({ references }) => new Map(references.map(({ index, to }) => [index, to])));
  const texts = new Map<string, OtherText>();
  const calls = new Set<number | null>();
  const numbers: number[] = [];
  for (const index of places.keys()) {
    if (places[index]! >= 0 && !changed.has(index)) continue;
    const [at, now] = [used!.get(index), usedNow!.get(index)];
    if (at === undefined && now === undefined && NUMBER.test(textOf(before[index]!)) && textOf(before[index]!).replace(NUMBER, "") === textOf(after[index]!).replace(NUMBER, "")) {
      numbers.push(index);
      continue;
    }
    const [from, to] = [at === undefined ? "" : contentOf(old, at), now === undefined ? "" : contentOf(next, now)];
    if (!from.startsWith(TEXT) || !to.startsWith(TEXT) || from === to) return null;
    texts.set(`${from}\0${to}`, { from: from.slice(TEXT.length), to: to.slice(TEXT.length) });
    calls.add(callAfter(before, one, index));
  }
  const isWithText = (call: number | null) => call !== null && calls.has(call);
  const [text, ...others] = texts.values();
  return text && others.length === 0 && numbers.every((index) => isWithText(callAfter(before, one, index))) ? text : null;
}

const TEXT = "text ";
/** `mov edx, 0x1234` */
const NUMBER = /(?<=^mov \w+, )(?:0x[0-9a-f]+|\d+)$/;
const textOf = ({ text: { mnemonic, operands } }: Instruction) => `${mnemonic} ${operands}`;

/** The call that comes after a line on every way. null: there is none. */
function callAfter(rows: readonly Instruction[], { jumps }: CodeShape, index: number): number | null {
  const seen = new Set<number>();
  for (let i = index + 1; i < rows.length && !seen.has(i);) {
    seen.add(i);
    const { mnemonic } = rows[i]!.text;
    const [to] = jumps.get(i) ?? [];
    if (mnemonic === "call" || (mnemonic === "jmp" && to === undefined)) return i;
    if (mnemonic === "jmp" && to! >= 0) i = to!;
    else if (/^(?:j|ret|ud2|int)/.test(mnemonic)) return null;
    else i++;
  }
  return null;
}
