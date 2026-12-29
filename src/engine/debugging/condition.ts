import { encode } from "./encode.ts";
import { evaluateTruth, type Moment } from "./evaluate.ts";
import { type FileNames, parseTruth } from "./expression.ts";

/** Says if a stop at a breakpoint is one that the user wants. */
export interface Condition {
  /** null: the process does not have the memory that it needs. */
  evaluate(moment: Moment): Promise<boolean | null>;
  /** The same for our QEMU. null: QEMU cannot check it, so each breakpoint has to stop the process. */
  encode(toProcess: Moment["toProcess"]): Uint8Array | null;
}

export const CONDITION_EXAMPLES = `It can be rdi==5, u32[rsp+8]!=0, text[rdi]=="hello" or rdx>rcx && hit>=3`;

export function parseCondition(text: string, names: FileNames): Condition | { problem: string } {
  const found = parseTruth(text, names);
  if ("problem" in found) return { problem: `${text} is not a condition: ${found.problem}. ${CONDITION_EXAMPLES}` };
  const { operation } = found;
  return { evaluate: (moment) => evaluateTruth(operation, moment), encode: (toProcess) => encode(operation, toProcess) };
}
