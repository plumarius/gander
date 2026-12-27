// PROTOTYPE. The convention of Windows x64: each argument has one of four places, for both kinds of registers.
import { type Convention, type Placed } from "../../src/engine/inference/convention.ts";
import { isRecord, shapeOfTyped, sizeOfTyped, type Typed } from "../../src/engine/inference/typed.ts";
import type { Signature } from "../../src/engine/signatures/signatures.ts";

const REGISTERS = [1, 2, 8, 9];
/** rax, rcx, rdx, r8 to r11. rsi and rdi are kept. */
export const CHANGED = [0, 1, 2, 8, 9, 10, 11];
export const maskOf = (registers: readonly number[]) => registers.reduce((mask, register) => mask | (1 << register), 0);

/** A record fits in a register only with 1, 2, 4 or 8 bytes. */
const isBehindPointer = (type: Typed) => isRecord(shapeOfTyped(type)) && ![1, 2, 4, 8].includes(sizeOfTyped(type) ?? 0);

function argumentsOf({ function: { parameters, returns }, types }: Signature): Placed[] {
  const first = returns !== null && isBehindPointer({ types, id: returns }) ? 1 : 0;
  return parameters.flatMap(({ name, type: id }, i): Placed[] => {
    const type = id === null ? null : { types, id };
    const shape = type && shapeOfTyped(type);
    const n = i + first;
    if (n >= REGISTERS.length) return [{ place: { stack: n * 8 }, name, type }]; // after the 32 bytes for the registers
    return shape?.kind === "number" && shape.format === "float" ? [] : [{ place: { register: REGISTERS[n]! }, name, type }];
  });
}

export const WINDOWS: Convention = {
  language: "C", arguments: REGISTERS, result: 0, changedByCalls: CHANGED, floatArguments: 4,
  layout: (signature) => ({ arguments: argumentsOf(signature), results: signature.function.returns === null ? [] : [{ place: { register: 0 }, name: null, type: { types: signature.types, id: signature.function.returns } }] }),
};
