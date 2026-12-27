import { openDecoder } from "../../../src/decoder/index.ts";
import { analyzeImage } from "../../../src/engine/index.ts";
import { followValues } from "../../../src/engine/inference/followValues.ts";
import { stackRuleAt } from "../../../src/engine/inference/stackRule.ts";
import { RSP } from "../../../src/engine/inference/state.ts";
import { type Node, offsetOf } from "../../../src/engine/inference/node.ts";
import { CallFrames, CoreDump, loadImage, readDebugInfo } from "../../../src/loaders/index.ts";
import type { Address } from "../../../src/shared/index.ts";

/** How often gander knows where the stack is, and the same as `.eh_frame`. */
export interface StackMeasure {
  functions: number;
  /** The ones whose values go on changing. It has to be 0. */
  unsettled: number;
  /** The instructions where the frame address is `rsp` and a number. */
  right: number;
  wrong: number;
  unknown: number;
  /** Different, in functions whose rules leave out what a push, a pop or an `add rsp` does. Old compilers and the one of D do that. */
  incomplete: number;
  /** The same where it is `rbp` and a number. */
  frame: { right: number; wrong: number; unknown: number };
  /** Why `rsp` stops being known, with the number of instructions that follow without it. */
  causes: Record<string, number>;
  problems: string[];
}

/** How many functions of each file to look at. */
const SAMPLES = 1500;
const MAX_SIZE = 100_000;

export async function measureStack(path: string): Promise<StackMeasure | null> {
  const bytes = await Bun.file(path).bytes();
  const loaded = CoreDump.isCore(bytes) ? null : loadImage(bytes);
  if (loaded?.kind !== "loaded" || loaded.image.functionHints.length === 0) return null;
  const { image } = loaded;
  const decoder = await openDecoder();
  const open = analyzeImage(decoder, { ...image, debugSections: [] }, await readDebugInfo({ ...image, debugSections: [] }, loaded.bytes), loaded.bytes);
  const frames = CallFrames.read(loaded.bytes);
  const functions = [...open.functions].filter((entry) => entry.kind === "code" && entry.ranges.reduce((sum, { size }) => sum + size, 0) <= MAX_SIZE);
  const every = Math.max(1, Math.ceil(functions.length / SAMPLES));
  const result: StackMeasure = { functions: 0, unsettled: 0, right: 0, wrong: 0, unknown: 0, incomplete: 0, frame: { right: 0, wrong: 0, unknown: 0 }, causes: {}, problems: [] };
  for (const entry of functions.filter((_, i) => i % every === 0)) {
    if (entry.kind !== "code" || !frames.frameAt(entry.address)) continue;
    result.functions++;
    let hasProblem = false;
    const { steps, isSettled } = followValues(open, entry);
    if (!isSettled) result.unsettled++;
    const causeOf = causesIn(steps);
    const isIncomplete = hasIncompleteRules(steps);
    for (const [at, step] of steps) {
      if (offsetOf(step.stack) === null) {
        const cause = causeOf(step.stack, at);
        result.causes[cause] = (result.causes[cause] ?? 0) + 1;
      }
      const rule = stackRuleAt(frames, at);
      if (!rule) continue;
      const expected = rule.offset;
      const [node, count] = rule.register === RSP ? [step.stack, result] : [step.frame, result.frame];
      const found = offsetOf(node);
      if (found === null) count.unknown++;
      else if (found === expected) count.right++;
      else if (isIncomplete) result.incomplete++;
      else {
        count.wrong++;
        if (!hasProblem) result.problems.push(`${open.names.ofFunction(entry.address)} at 0x${at.toString(16)}: ${rule.register === RSP ? "rsp" : "rbp"} is at ${expected}, and gander says ${found}`);
        hasProblem = true;
      }
    }
  }
  return result;

  function hasIncompleteRules(steps: ReturnType<typeof followValues>["steps"]): boolean {
    return [...steps].some(([at, { instruction: { operation, size } }]) => {
      if (operation.kind !== "push" && operation.kind !== "pop" && !(operation.kind === "addNumber" && operation.register === RSP)) return false;
      const [before, after] = [at, at + BigInt(size)].map((place) => stackRuleAt(frames, place));
      return before?.register === RSP && after?.register === RSP && before.offset === after.offset;
    });
  }

  /** Goes back to what made the first value of `rsp` that is not known. */
  function causesIn(steps: ReturnType<typeof followValues>["steps"]) {
    const makers = new Map<Node, string>();
    const order = [...steps].sort(([a], [b]) => (a < b ? -1 : 1));
    order.forEach(([at, { stack, instruction }], i) => {
      const next = order[i + 1];
      if (next && (instruction.flow.kind === "next" || instruction.flow.kind === "conditionalJump") && next[0] === at + BigInt(instruction.size) && next[1].stack !== stack && next[1].stack.source.kind === "unknown" && offsetOf(stack) !== null) {
        const { mnemonic, operands } = open.code.text(open.code.positionOf(at)!);
        makers.set(next[1].stack, `${mnemonic} ${operands.replaceAll(/0x[0-9a-f]+|\b\d+\b/g, "N")}`);
      }
    });
    return (node: Node, at: Address): string => {
      const seen = new Set([node]);
      for (const each of seen) {
        const maker = makers.get(each);
        if (maker) return maker;
        if (each.source.kind !== "oneOf") continue;
        const values = [...each.source.values];
        const offsets = values.map(offsetOf);
        if (offsets.every((offset) => offset !== null)) return new Set(offsets).size > 1 ? "paths with different offsets" : "?";
        values.forEach((value) => seen.add(value));
      }
      return "a path after `alloca`, or none from the start";
    };
  }
}
