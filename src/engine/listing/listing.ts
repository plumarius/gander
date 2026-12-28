import type { InstructionText } from "../../decoder/index.ts";
import type { SourceLine } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import type { DiscoveredFunction } from "../discovery/function.ts";
import { describeValues, type Meaning } from "../inference/describeValues.ts";
import type { JumpCondition } from "../inference/conditions.ts";
import type { OpenImage } from "../openImage.ts";
import { type CodeText, findCodeTexts } from "../texts/findCodeTexts.ts";
import { type Block, findBlocks } from "./blocks.ts";
import { type Cases, findCases } from "./cases.ts";
import { readFunction } from "./instructions.ts";
import { describeAddress, describeNumber, describeUsed, type Reference } from "./reference.ts";

export type ListingRow =
  | {
    kind: "instruction"; address: Address; bytes: Uint8Array<ArrayBuffer>; text: InstructionText;
    /** The block that has the instruction. */
    block: Block;
    /** Where a jump or a call goes, when the instruction itself has the address. */
    target: Address | null;
    /** The cases of a switch that start here. */
    cases: readonly Cases[];
    reference: Reference | null;
    /** The address that it stores or compares, as in `mov qword ptr [rip + 0x2000], 0x401000`, when `reference` is the place. */
    number: Reference | null;
    source: SourceLine | null;
    /** It goes to a function that never returns. */
    neverReturns: boolean;
    /** null: the types do not say anything about it. */
    meaning: Meaning | null;
    /** What must be true for a conditional jump to happen. null: it is no such jump, or gander has no words for it. */
    condition: JumpCondition | null;
    /** What a call gives to the function, in order. null: it is no call, or nothing says what the function takes. */
    arguments: readonly string[] | null;
    /** Those that start in it, when the code compares or writes a text with numbers. */
    texts: readonly CodeText[];
    /** How many bytes the function has on the stack before it. null: not known, as after `alloca`. */
    depth: number | null;
    /** What the user or an agent wrote about it. */
    comment: string | null;
  }
  /** Bytes inside the function that no known path reaches: data, padding, or code after a computed jump. */
  | { kind: "gap"; address: Address; size: number; comment: string | null }
  /** Before the first row of a part that the compiler moved away, with the same address. A comment is in that row. */
  | { kind: "part"; address: Address; name: string; comment: null };

export function createListing(open: OpenImage, entry: DiscoveredFunction): ListingRow[] {
  const { code, debug, edits } = open;
  const jumps = new Map(entry.kind === "code" ? entry.switches.map((through) => [through.from, through]) : []);
  const blocks = findBlocks(code, entry).values();
  const cases = entry.kind === "code" ? findCases(entry) : null;
  const lastCalls = new Set(entry.kind === "code" ? entry.calls.filter((call) => open.functions.endsAt(entry.address, call)).map(({ from }) => from) : []);
  let block: Block | undefined;
  const values = entry.kind === "code" ? describeValues(open, entry) : null;
  const texts = Map.groupBy(entry.kind === "code" ? findCodeTexts(code, entry) : [], (text) => text.address);
  const commentAt = (address: Address) => edits.comments.get(address)?.value ?? null;

  return Array.from(readFunction(code, entry), (piece): ListingRow => {
    if (piece.kind === "part") {
      block = undefined;
      const address = code.addressOf(piece.position);
      return { kind: "part", address, name: open.names.ofFunction(address), comment: null };
    }
    if (piece.kind === "gap") {
      const address = code.addressOf(piece.position);
      return { kind: "gap", address, size: piece.size, comment: commentAt(address) };
    }
    const { offset, size, flow } = piece.instruction;
    const address = code.addressOf(offset);
    if (!block || address > block.last) block = blocks.next().value!;
    const through = jumps.get(address);
    const target = "to" in flow ? flow.to : null;
    const { memory } = piece.instruction;
    const text = code.text(offset);
    const number = describeNumber(open, piece.instruction);
    return {
      kind: "instruction", address, block,
      bytes: code.bytes(offset, size).slice(), // apart from the file, because a row can go to another thread
      text,
      target,
      cases: cases?.get(address) ?? [],
      reference: through ? { kind: "switch", switch: through } : target !== null ? describeAddress(open, target) : memory !== null ? describeUsed(open, piece.instruction, memory, text.mnemonic) : number,
      number: memory === null ? null : number,
      source: debug.lines.at(address),
      neverReturns: lastCalls.has(address),
      meaning: values?.meanings.get(address) ?? null,
      condition: values?.conditions.get(address) ?? null,
      arguments: values?.arguments.get(address) ?? null,
      texts: texts.get(address) ?? [],
      depth: values?.depths.get(address) ?? null,
      comment: commentAt(address),
    };
  });
}
