import type { Operator } from "../../decoder/index.ts";
import type { EnumType } from "../../loaders/index.ts";

export interface NamedValue { kind: "name"; text: string; enum?: EnumType }

/** What a value is, in words. The kind says when it needs brackets, and which numbers can be added. */
export type Expression =
  /** A name, a call, a register or a place in memory. `enum`: its type, when that has names for the numbers. */
  | NamedValue
  | { kind: "number"; value: bigint }
  /** Only some bits of something, or a place in memory with so many, such as `u8(eax)` or `i32[rbx]`. `inside` has the brackets. */
  | { kind: "bits"; isSigned: boolean; bits: number; inside: string }
  /** Something times a number. */
  | { kind: "product"; text: string }
  /** The parts, with their brackets, and all the numbers in one. */
  | { kind: "sum"; parts: readonly string[]; number: bigint }
  | { kind: "operation"; text: string }
  /** With an operator that C puts after `==`, such as `&`. */
  | { kind: "bitwise"; text: string };

export const named = (text: string): NamedValue => ({ kind: "name", text });

/** 0 to 9 as they are, and `0x1f` for 31, as in the instructions. */
export const numberText = (value: bigint): string => (value < 0n ? `-${numberText(-value)}` : value < 10n ? `${value}` : `0x${value.toString(16)}`);

export function expressionText(expression: Expression): string {
  switch (expression.kind) {
    case "name": case "product": case "operation": case "bitwise": return expression.text;
    case "bits": return `${expression.isSigned ? "i" : "u"}${expression.bits}${expression.inside}`;
    case "number": return numberText(expression.value);
    case "sum": {
      const { parts, number } = expression;
      return `${parts.join(" + ")}${number === 0n ? "" : number < 0n ? ` - ${numberText(-number)}` : ` + ${numberText(number)}`}`;
    }
  }
}

/** Only the lowest bits. The ones above are 0, or the sign of these. */
export function takeBits(expression: Expression, bits: number, isSigned: boolean): Expression {
  // `u8(i8(rax))` is `u8(rax)`, and a place in memory with as many bits only changes its letter.
  const isInside = expression.kind === "bits" && (expression.bits === bits || (expression.bits > bits && expression.inside.startsWith("(")));
  return { kind: "bits", isSigned, bits, inside: isInside ? expression.inside : `(${expressionText(expression)})` };
}

/** It loses what does not fit in its bytes. */
export const isComputed = ({ kind }: Expression): boolean => kind === "product" || kind === "sum" || kind === "operation" || kind === "bitwise";

export function addExpressions(a: Expression, b: Expression): Expression {
  const [left, right] = [partsOf(a), partsOf(b)];
  const parts = [...left.parts, ...right.parts];
  const number = left.number + right.number;
  if (parts.length === 0) return { kind: "number", value: number };
  return number === 0n && parts.length === 1 ? (left.parts.length === 1 ? a : b) : { kind: "sum", parts, number };
}

function partsOf(expression: Expression): { parts: readonly string[]; number: bigint } {
  switch (expression.kind) {
    case "sum": return expression;
    case "number": return { parts: [], number: expression.value };
    case "operation": case "bitwise": return { parts: [`(${expression.text})`], number: 0n };
    case "name": case "product": case "bits": return { parts: [expressionText(expression)], number: 0n };
  }
}

export const multiply = (expression: Expression, by: bigint): Expression => (by === 1n ? expression : { kind: "product", text: `${bracketed(expression)}*${numberText(by)}` });

/** null: the listing has no words for it. */
export function computeExpression(operator: Operator, left: Expression, right: Expression): Expression | null {
  const joined = (symbol: string, kind: "operation" | "bitwise" = "operation"): Expression => ({ kind, text: `${bracketed(left)} ${symbol} ${bracketed(right)}` });
  switch (operator) {
    case "add": return addExpressions(left, right);
    case "subtract": return right.kind === "number" ? addExpressions(left, { kind: "number", value: -right.value }) : joined("-");
    case "multiply": return right.kind === "number" ? multiply(left, right.value) : joined("*");
    case "shiftLeft": return right.kind === "number" ? multiply(left, 1n << right.value) : null;
    case "shiftRight": return joined(">>");
    case "and": return joined("&", "bitwise");
    case "or": return joined("|", "bitwise");
    case "xor": return joined("^", "bitwise");
    case "compare": case "test": return null;
  }
}

const bracketed = (expression: Expression): string => (expression.kind === "sum" || expression.kind === "operation" || expression.kind === "bitwise" ? `(${expressionText(expression)})` : expressionText(expression));
