import type { Condition, Instruction, Side } from "../../decoder/index.ts";
import type { Address } from "../../shared/index.ts";
import { enumText } from "../values/enumText.ts";
import { type Expression, expressionText, named, numberText, takeBits } from "./expression.ts";
import type { Expressions } from "./expressions.ts";
import type { GraphBlock } from "./graph.ts";
import type { ValueFlow } from "./valueFlow.ts";

type Comparison = "==" | "!=" | "<" | "<=" | ">=" | ">";

/** What must be true for a conditional jump to happen. `sign`: how it compares, when that changes the answer. */
export interface JumpCondition { left: string; comparison: Comparison; right: string; sign: "signed" | "unsigned" | null }

/** As in `rax - rbx < 2 unsigned`. */
export const conditionText = ({ left, comparison, right, sign }: JumpCondition): string => `${left} ${comparison} ${right}${sign ? ` ${sign}` : ""}`;

/** What each condition asks after `cmp a, b`. null: it asks something else, as `js` does. */
const AFTER_COMPARE: Record<Condition, [Comparison, JumpCondition["sign"]] | null> = {
  equal: ["==", null], notEqual: ["!=", null],
  below: ["<", "unsigned"], belowOrEqual: ["<=", "unsigned"], aboveOrEqual: [">=", "unsigned"], above: [">", "unsigned"],
  less: ["<", "signed"], lessOrEqual: ["<=", "signed"], greaterOrEqual: [">=", "signed"], greater: [">", "signed"],
  negative: null, notNegative: null, other: null,
};
/** What each one asks of a result, against 0. The ones with a carry or an overflow need an instruction that never has one. */
const OF_RESULT: Partial<Record<Condition, Comparison>> = { equal: "==", notEqual: "!=", negative: "<", notNegative: ">=" };
const OF_BITS: Partial<Record<Condition, Comparison>> = { ...OF_RESULT, less: "<", lessOrEqual: "<=", greaterOrEqual: ">=", greater: ">" };

/** The condition of the jump at the end of each block, by its address. The ones that gander has no words for are left out. */
export function findConditions(blocks: readonly GraphBlock[], start: Address, expressions: Expressions, { steps }: ValueFlow): Map<Address, JumpCondition> {
  const found = new Map<Address, JumpCondition>();
  for (const block of blocks) {
    const { address, instruction: { flow } } = block.instructions.at(-1)!;
    if (flow.kind !== "conditionalJump") continue;
    const compared = lastFlags(blocks, start, block);
    const condition = compared && steps.has(address) ? readCondition(flow.condition, compared, address, expressions) : null;
    if (condition) found.set(address, condition);
  }
  return found;
}

type Placed = GraphBlock["instructions"][number];

/** The instruction that wrote the flags last. In `cmp; ja; je`, the second jump uses the same comparison, and it is the only one before that block. */
function lastFlags(blocks: readonly GraphBlock[], start: Address, block: GraphBlock): Placed | null {
  const inBlock = ({ instructions }: GraphBlock) => instructions.findLast(({ instruction }) => instruction.writesFlags || instruction.flow.kind === "call");
  const isOnlyAfter = block.before.length === 1 && block.throwing.length === 0 && block.first !== start;
  const found = inBlock(block) ?? (isOnlyAfter ? inBlock(blocks[block.before[0]!]!) : undefined);
  return found && found.instruction.flow.kind !== "call" ? found : null;
}

function readCondition(condition: Condition, { address: from, instruction }: Placed, at: Address, expressions: Expressions): JumpCondition | null {
  const { arithmetic } = instruction;
  if (!arithmetic) return null;
  const { operator, left, right, width } = arithmetic;
  /** `<` and the others look at the sign. */
  const signOf0 = OF_BITS[condition] && condition !== "equal" && condition !== "notEqual" ? "signed" : null;
  const against0 = (value: string | null, comparison: Comparison | undefined): JumpCondition | null => (value === null || !comparison ? null : { left: value, comparison, right: "0", sign: null });
  const valueOf = (side: Side, sign: JumpCondition["sign"]) => (side.kind === "number" ? null : sideOf(side, from, at, width, sign, expressions));
  const sideText = (side: Side, sign: JumpCondition["sign"]) => (side.kind === "number" ? comparedNumber(side.value, width, sign) : textOf(valueOf(side, sign)));
  /** `GetLastError() == ERROR_ACCESS_DENIED`: the type of the value has a name for the number. */
  const nameOfNumber = (value: Expression | null, number: bigint, comparison: Comparison | undefined) =>
    ((comparison === "==" || comparison === "!=") && value?.kind === "name" && value.enum && Number(value.enum.size) === width ? enumText(value.enum, number, width * 8) : null);
  const compared = (): JumpCondition | null => {
    const [comparison, sign] = AFTER_COMPARE[condition] ?? [];
    const a = sideText(left, sign ?? null);
    const b = (right.kind === "number" ? nameOfNumber(valueOf(left, null), right.value, comparison) : null) ?? sideText(right, sign ?? null);
    if (!comparison || a === null || b === null) return null;
    // The code read one place twice, and `u8[rbx] != u8[rbx]` would say that nothing can change it.
    if (a === b && !isConstant(a)) {
      const [first, second] = [left, right].map((side) => {
        const name = side.kind === "register" ? expressions.nameOf(side.register, from, at, width) : a;
        return name && side.kind === "register" && width < 4 ? expressionText(takeBits(named(name), width * 8, sign === "signed")) : name;
      });
      return first && second ? { left: first, comparison, right: second, sign: sign! } : null;
    }
    return { left: a, comparison, right: b, sign: b === "0" && sign === "signed" ? null : sign! };
  };
  switch (operator) {
    case "compare": return compared();
    case "test": {
      const isAlone = left.kind === "register" && right.kind === "register" && left.register === right.register;
      const a = sideText(left, isAlone ? signOf0 : null);
      const comparison = OF_BITS[condition];
      const name = isAlone ? nameOfNumber(valueOf(left, null), 0n, comparison) : null;
      if (isAlone) return name && a !== null ? { left: a, comparison: comparison!, right: name, sign: null } : against0(a, comparison);
      if (signOf0) return null;
      const b = sideText(right, null);
      return against0(a === null || b === null ? null : `(${a} & ${b})`, OF_BITS[condition]);
    }
    case "subtract": return OF_RESULT[condition] ? against0(resultText(instruction, from, at, width, signOf0, expressions), OF_RESULT[condition]) : compared();
    case "and": case "or": case "xor": return against0(resultText(instruction, from, at, width, signOf0, expressions), OF_BITS[condition]);
    case "add": case "shiftLeft": case "shiftRight": return against0(resultText(instruction, from, at, width, signOf0, expressions), OF_RESULT[condition]);
    case "multiply": return null; // it says nothing about 0
  }
}

/** What the instruction gave, when it is still there at the jump. */
function resultText({ arithmetic }: Instruction, from: Address, at: Address, width: number, sign: JumpCondition["sign"], expressions: Expressions): string | null {
  const { left, to } = arithmetic!;
  if (to === null) return left.kind === "memory" ? textOf(sideOf(left, from, at, width, sign, expressions)) : null;
  return expressions.isWrittenBy(to, at, from) ? textOf(sideOf({ kind: "register", register: to }, at, at, width, sign, expressions)) : null;
}

/** `from`: where the code uses it. `at`: where the text will be. */
function sideOf(side: Exclude<Side, { kind: "number" }>, from: Address, at: Address, width: number, sign: JumpCondition["sign"], expressions: Expressions): Expression | null {
  const value = side.kind === "memory" ? expressions.ofMemory(from, at) : expressions.ofRegister(side.register, at, Math.max(width, 4), from);
  // The code compares fewer bytes than the value has, so what is above them does not count.
  const isCut = side.kind === "register" && width < 4 && width < expressions.widthOfRegister(side.register, from);
  // `u8[rbx] < 0` could never be true.
  const hasSign = sign === "signed" && value?.kind === "bits" && value.bits === width * 8;
  return value && (isCut || hasSign) ? takeBits(value, width * 8, sign === "signed") : value;
}

/** A number or the address of a variable. */
const isConstant = (text: string) => /^[&\d-]/.test(text);

const textOf = (expression: Expression | null) => expression && (expression.kind === "bitwise" ? `(${expressionText(expression)})` : expressionText(expression));

/** An instruction does not say if its number has a sign. When the comparison does not either, only a small one is negative, as -1 is. */
function comparedNumber(value: bigint, width: number, sign: JumpCondition["sign"]): string {
  const [signed, unsigned] = [BigInt.asIntN(width * 8, value), BigInt.asUintN(width * 8, value)];
  const isNegative = sign === "signed" || (sign === null && width >= 4 && signed > -0x1000n);
  const letter = width === 1 && unsigned >= 0x20n && unsigned < 0x7fn ? ` '${String.fromCharCode(Number(unsigned))}'` : "";
  return `${numberText(isNegative ? signed : unsigned)}${letter}`;
}
