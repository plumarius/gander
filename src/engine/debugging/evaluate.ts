import type { RegisterValues } from "../../debugger/index.ts";
import { type Address, address } from "../../shared/index.ts";
import { integerOf } from "../run/integers.ts";
import type { Calculation, Comparison, NumberOperation, TruthOperation } from "./operations.ts";

/** A process that is stopped. */
export interface Moment {
  registers: RegisterValues;
  read(at: Address, size: number): Promise<Uint8Array | null>;
  /** The process can have the open file at another address. null: it does not have it. */
  toProcess(at: Address): Address | null;
  /** How many times the process got to the places where the user wants to stop, with this one. */
  hit: number;
}

const PAGE = 4096n;
const MAX_TEXT = 4096;

/** null: the process does not have the memory. */
export async function evaluateNumber(operation: NumberOperation, moment: Moment): Promise<bigint | null> {
  switch (operation.kind) {
    case "constant": return operation.value;
    case "inFile": return moment.toProcess(operation.at);
    case "register": return integerOf(moment.registers.get(operation.name)!.subarray(operation.first, operation.first + operation.size));
    case "hit": return BigInt(moment.hit);
    case "read": {
      const at = await evaluateNumber(operation.at, moment);
      const bytes = at === null ? null : await moment.read(address(BigInt.asUintN(64, at)), operation.size);
      return bytes && (operation.hasSign ? BigInt.asIntN(operation.size * 8, integerOf(bytes)) : integerOf(bytes));
    }
    case "signed": {
      const value = await evaluateNumber(operation.of, moment);
      return value === null ? null : BigInt.asIntN(operation.size * 8, value);
    }
    case "negative": {
      const value = await evaluateNumber(operation.of, moment);
      return value === null ? null : -value;
    }
    case "calculate": {
      const [left, right] = [await evaluateNumber(operation.left, moment), await evaluateNumber(operation.right, moment)];
      return left === null || right === null ? null : calculate(operation.operator, left, right);
    }
  }
}

/** null: the process does not have the memory that it needs. */
export async function evaluateTruth(operation: TruthOperation, moment: Moment): Promise<boolean | null> {
  switch (operation.kind) {
    case "compare": {
      const [left, right] = [await evaluateNumber(operation.left, moment), await evaluateNumber(operation.right, moment)];
      return left === null || right === null ? null : compare(operation.operator, left, right);
    }
    case "compareText": {
      const at = await evaluateNumber(operation.at, moment);
      const found = at === null ? null : await readText(moment, address(BigInt.asUintN(64, at)));
      return found && (operation.operator === "contains" ? found.includes(operation.wanted) : found.equals(operation.wanted) === (operation.operator === "=="));
    }
    case "join": {
      // What the process does not have is not true, but the other side of || can be.
      const decides = operation.operator === "||";
      const left = await evaluateTruth(operation.left, moment);
      if (left === decides) return left;
      const right = await evaluateTruth(operation.right, moment);
      return right === decides ? right : left === null || right === null ? null : right;
    }
  }
}

export function calculate(operator: Calculation, left: bigint, right: bigint): bigint {
  switch (operator) {
    case "+": return left + right;
    case "-": return left - right;
    case "*": return left * right;
    case "&": return left & right;
  }
}

function compare(operator: Comparison, left: bigint, right: bigint): boolean {
  switch (operator) {
    case "==": return left === right;
    case "!=": return left !== right;
    case "<": return left < right;
    case ">": return left > right;
    case "<=": return left <= right;
    case ">=": return left >= right;
  }
}

/** The bytes until a zero. The memory can end in the page after it, so it goes one page at a time. */
async function readText({ read }: Moment, start: Address): Promise<Buffer | null> {
  const parts: Uint8Array[] = [];
  for (let at = start, size = 0; size < MAX_TEXT;) {
    const length = Math.min(Number(PAGE - (at % PAGE)), MAX_TEXT - size);
    const bytes = await read(at, length);
    if (bytes === null) return size === 0 ? null : Buffer.concat(parts);
    const end = bytes.indexOf(0);
    parts.push(end < 0 ? bytes : bytes.subarray(0, end));
    if (end >= 0) break;
    size += length;
    at = address(at + BigInt(length));
  }
  return Buffer.concat(parts);
}
