import { address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";
import { type CodeShape, contentOf } from "./codeShape.ts";
import { fieldOf, textWithoutField } from "./fields.ts";
import { kindOfJump, NEAR } from "./jumps.ts";
import { onlyText, type OtherText } from "./onlyText.ts";
import type { Instruction, PairedLines } from "./pairLines.ts";
import { isSource } from "./sourceLines.ts";
import { slotOf } from "./stackSlots.ts";

/** What a function has now that says why it changed. A fix of a bug often adds a comparison, a message or a call. */
export interface WhatChanged {
  /** Comparisons that the old code does not have, with the jump that uses them, as in `cmp eax, 0x1000 (ja)`. Those with a number other than 0, 1 and -1 are first: they can be a limit. */
  checks: readonly string[];
  /** Comparisons with another number than before, as in `cmp rbx, 0x20 -> 0x30`. */
  limits: readonly string[];
  /** Imports and texts that the old code does not use. */
  uses: readonly { kind: "import" | "text"; text: string }[];
  /** All that changed is how far from a pointer it reads or writes. null: something else changed too. */
  offsets: readonly { from: number; to: number }[] | null;
  /** All that changed is this text. null: something else changed too. */
  text: OtherText | null;
}

export function whatChanged(old: OpenImage, next: OpenImage, one: CodeShape, other: CodeShape, lines: PairedLines): WhatChanged {
  const { before, after, places, changed } = lines;
  const kept = new Set(places.filter((place, index) => place >= 0 && !changed.has(index)));
  const gone = before.flatMap((_, index) => (places[index]! < 0 || changed.has(index) ? [index] : []));
  const added = after.flatMap((_, index) => (kept.has(index) ? [] : [index]));
  const left = Map.groupBy(before.flatMap((_, index) => checkAt(old, before, index) ?? []), ({ key }) => key);
  const fresh = [...kept, ...added].flatMap((index) => checkAt(next, after, index) ?? []).filter(({ key }) => !left.get(key)?.pop()); // a check that is still there takes its own one first
  const [checks, limits] = [[] as Check[], new Set<string>()];
  const others = Map.groupBy([...left.values()].flat().filter(({ number }) => number !== null), ({ withoutNumber }) => withoutNumber);
  for (const check of fresh) {
    const was = check.number === null ? undefined : others.get(check.withoutNumber)?.shift();
    if (was) limits.add(`${check.text.replace(/ \(\w+\)$/, "").replace(/, [^,]*$/, "")}, ${was.number} -> ${check.number}`);
    else checks.push(check);
  }
  const known = new Set(one.references.map(({ to }) => contentOf(old, to)));
  const isAdded = new Set(added);
  const uses = new Set(other.references.flatMap(({ index, to }) => (isAdded.has(index) ? [contentOf(next, to)] : [])).filter((content) => content !== "" && !known.has(content)));
  return {
    checks: [...new Map(checks.toReversed().map(({ key, ...check }) => [key, check])).values()].reverse().sort((a, b) => Number(b.isLimit) - Number(a.isLimit)).map(({ text }) => text),
    limits: [...limits],
    uses: [...uses].flatMap((content) => {
      const [, kind, text] = /^(import|text) ([\s\S]*)$/.exec(content)!;
      return isSource(text!) ? [] : [{ kind: kind as "import" | "text", text: text! }];
    }),
    offsets: added.length === gone.length ? offsetsOf(gone.map((index) => [before[index]!, after[places[index]!]])) : null,
    text: onlyText(old, next, one, other, lines),
  };
}

function offsetsOf(pairs: readonly (readonly [Instruction, Instruction | undefined])[]): WhatChanged["offsets"] {
  const found = new Map<string, { from: number; to: number }>();
  for (const [one, other] of pairs) {
    if (!other || fieldOf(one) === null || textWithoutField(one) !== textWithoutField(other)) return null;
    const [from, to] = [fieldOf(one)!, fieldOf(other)!];
    if (from === to) return null;
    found.set(`${from} ${to}`, { from, to });
  }
  return found.size === 0 ? null : [...found.values()];
}

const NUMBER = /, (-?(?:0x[0-9a-f]+|\d+))$/;
const REGISTER = /\b(?:[re]?(?:[abcd]x|[sd]i|bp)|[abcd][lh]|[sd]il|bpl|r\d+[bwd]?)\b/g;

/** `number`: the one that it compares with, or null. `isLimit`: the number can be one. */
interface Check { key: string; withoutNumber: string; number: string | null; text: string; isLimit: boolean }

/** The same comparison in both versions has the same key, also with other registers, in another place of the stack, with the opposite jump, or with an address that moved. */
function checkAt({ memory }: OpenImage, rows: readonly Instruction[], index: number): Check | null {
  const row = rows[index]!;
  const { mnemonic, operands } = row.text;
  if (mnemonic !== "cmp" && mnemonic !== "test") return null;
  const jump = rows.slice(index + 1, index + 1 + NEAR).find(({ text }) => /^(?:j(?!mp)|set|cmov)/.test(text.mnemonic))?.text.mnemonic;
  if (jump === undefined) return null;
  const place = slotOf(row) === null ? operands : operands.replace(/\[[^\]]*\]/, "[stack]");
  const [, number = null] = NUMBER.exec(operands) ?? [];
  const hasAddress = number?.startsWith("0x") && memory.fixedAddress && memory.mappingOf(address(BigInt(number))) !== null;
  const shape = (number === null ? place : place.slice(0, -number.length)).replace(/\[(?!stack)[^\]]*\]/, "[]").replace(REGISTER, "register");
  const withoutNumber = `${mnemonic} ${shape} ${kindOfJump(jump)}`;
  const known = hasAddress ? null : number;
  return { key: `${withoutNumber} ${hasAddress ? "address" : number}`, withoutNumber, number: known, text: `${mnemonic} ${operands} (${jump})`, isLimit: mnemonic === "cmp" && known !== null && !/^-?[01]$/.test(known) };
}
