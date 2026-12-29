import { address } from "../shared/index.ts";
import type { Arithmetic, Condition, Flow, Instruction, Operand, Operation, Operator, Side } from "./instruction.ts";

/** Must match `Record` and the enums in capstone/decode.c. */
export const RECORD_SIZE = 72;
const HAS_TARGET = 1;
const HAS_MEMORY = 2;
const WRITES_MEMORY = 4;
const WRITES_FLAGS = 8;
const HAS_ACCESS = 16;
const ASKS_EQUAL = 32;
const CONDITIONS: readonly Condition[] = ["other", "below", "belowOrEqual", "aboveOrEqual", "above", "equal", "notEqual", "less", "lessOrEqual", "greaterOrEqual", "greater", "negative", "notNegative"];
const OPERATORS: readonly Operator[] = ["add", "subtract", "multiply", "and", "or", "xor", "shiftLeft", "shiftRight", "compare", "test"];
const OTHER: Operation = { kind: "other" };

export function readRecord(view: DataView, at: number, base: number): Instruction {
  const has = view.getUint8(at + 40);
  const flow = readFlow(view, at, has);
  const memory = has & HAS_MEMORY ? address(view.getBigUint64(at + 8, true)) : null;
  const arithmetic = readArithmetic(view, at);
  const fixed = fixedResult(arithmetic);
  return {
    offset: base + view.getUint32(at + 32, true),
    size: view.getUint8(at + 38),
    flow,
    memory,
    operation: (flow.kind === "jump" || flow.kind === "call") && flow.to === null ? readJump(view, at)
      : fixed !== null ? { kind: "store", at: readOperand(view, at), from: null, number: fixed, width: arithmetic!.width } : readOperation(view, at),
    access: has & HAS_ACCESS ? { ...readOperand(view, at), width: view.getUint8(at + 43) } : null,
    arithmetic,
    reads: view.getUint16(at + 64, true),
    writes: view.getUint16(at + 36, true),
    writesMemory: (has & WRITES_MEMORY) !== 0,
    writesFlags: (has & WRITES_FLAGS) !== 0,
    asksEqual: (has & ASKS_EQUAL) !== 0,
  };
}

/** `and dword ptr [rsp + 0x20], 0` writes a 0 with fewer bytes than `mov`, and `or` does it for -1. */
function fixedResult(arithmetic: Arithmetic | null): bigint | null {
  if (arithmetic?.left.kind !== "memory" || arithmetic.right.kind !== "number") return null;
  const { operator, right: { value } } = arithmetic;
  return (operator === "and" && value === 0n) || (operator === "or" && value === -1n) ? value : null;
}

function readFlow(view: DataView, at: number, has: number): Flow {
  const flow = view.getUint8(at + 39);
  const to = has & HAS_TARGET ? address(view.getBigUint64(at, true)) : null;
  switch (flow) {
    case 0: return { kind: "next" };
    case 1: return { kind: "jump", to };
    case 2: return { kind: "conditionalJump", to, condition: CONDITIONS[view.getUint8(at + 42)]! };
    case 3: return { kind: "call", to };
    case 4: return { kind: "return" };
    case 5: return { kind: "stop" };
    case 6: return { kind: "invalid" };
    default: throw new Error(`capstone/decode.c gave the unknown flow ${flow}`);
  }
}

function readRegister(view: DataView, at: number): number | null {
  const register = view.getUint8(at);
  return register === 0xff ? null : register;
}

function readOperand(view: DataView, at: number): Operand {
  // An address relative to the instruction is already a fixed one.
  const fixed = view.getUint8(at + 40) & HAS_MEMORY;
  return {
    base: readRegister(view, at + 46),
    index: readRegister(view, at + 47),
    scale: view.getUint8(at + 48),
    displacement: fixed ? view.getBigUint64(at + 8, true) : view.getBigInt64(at + 16, true),
  };
}

function readArithmetic(view: DataView, at: number): Arithmetic | null {
  const operator = view.getUint8(at + 50);
  if (operator === 0) return null;
  const readSide = (side: number): Side => {
    const register = view.getUint8(side);
    return register === 0xfe ? { kind: "memory" } : register === 0xfd ? { kind: "number", value: view.getBigInt64(at + 56, true) } : { kind: "register", register };
  };
  return { operator: OPERATORS[operator - 1]!, left: readSide(at + 51), right: readSide(at + 52), width: view.getUint8(at + 53), to: readRegister(view, at + 54) };
}

function readJump(view: DataView, at: number): Operation {
  const register = readRegister(view, at + 45);
  if (register !== null) return { kind: "jumpToRegister", register };
  return { kind: "jumpToMemory", from: readOperand(view, at) };
}

function readOperation(view: DataView, at: number): Operation {
  const operation = view.getUint8(at + 41);
  if (operation === 0) return OTHER;
  const to = view.getUint8(at + 44);
  const from = view.getUint8(at + 45);
  const immediate = view.getBigInt64(at + 24, true);
  const signTo = view.getUint8(at + 49) || null;
  switch (operation) {
    case 1: return { kind: "copy", to, from, width: view.getUint8(at + 43), signTo };
    case 2: return { kind: "load", to, from: readOperand(view, at), width: view.getUint8(at + 43), signTo };
    case 3: return { kind: "address", to, of: readOperand(view, at) };
    case 4: return { kind: "add", to, from };
    case 5: return { kind: "compareRegister", register: to, with: immediate, width: view.getUint8(at + 43) };
    case 6: return { kind: "compareMemory", operand: readOperand(view, at), with: immediate, width: view.getUint8(at + 43) };
    case 7: return { kind: "mask", to, with: immediate };
    case 8: {
      const register = readRegister(view, at + 45);
      return { kind: "store", at: readOperand(view, at), from: register, number: register === null ? immediate : null, width: view.getUint8(at + 43) };
    }
    case 9: case 13: return { kind: "addNumber", register: to, number: immediate, isSubtraction: operation === 13 };
    case 10: return { kind: "push", from: readRegister(view, at + 45), number: null };
    case 11: return { kind: "pop", register: from };
    case 12: return { kind: "leave" };
    case 14: return { kind: "compareRegisters", register: to, from };
    case 15: return { kind: "compareWithMemory", register: to, operand: readOperand(view, at), width: view.getUint8(at + 43) };
    case 16: return { kind: "xorNumber", register: to, with: immediate };
    case 17: return { kind: "xorRegister", register: to, from };
    case 18: return { kind: "xorMemory", register: to, operand: readOperand(view, at), width: view.getUint8(at + 43) };
    case 19: return { kind: "orNumber", register: to, with: immediate };
    case 20: return { kind: "orRegister", register: to, from };
    case 21: return { kind: "addSmall", to, from, number: immediate };
    case 22: return { kind: "push", from: null, number: immediate };
    case 23: return { kind: "multiply", to, from, by: immediate };
    default: throw new Error(`capstone/decode.c gave the unknown operation ${operation}`);
  }
}
