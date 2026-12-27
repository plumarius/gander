import type { Instruction } from "../../decoder/index.ts";
import { type Address, address } from "../../shared/index.ts";
import type { Code } from "../code/code.ts";
import type { Memory } from "../memory.ts";
import type { Reference, References } from "./references.ts";
import type { Walk } from "./walk.ts";

/** The number in an instruction that can have the size of an address. Those of `and`, `or`, `test` and `add` are almost never one. */
function fullNumber({ operation }: Instruction): bigint | null {
  switch (operation.kind) {
    case "address": return operation.of.base === null && operation.of.index === null ? operation.of.displacement : null;
    case "store": return operation.width === 8 ? operation.number : null;
    case "compareMemory": case "compareRegister": return operation.width === 8 ? operation.with : null;
    case "push": return operation.number;
    default: return null;
  }
}

/** The address that an instruction has as a plain number, as in `mov edi, 0x402010` or `push 0x402010`. That only happens in an image that never moves. */
export function numberIn(instruction: Instruction, memory: Memory): Address | null {
  const number = memory.fixedAddress ? fullNumber(instruction) : null;
  if (number === null) return null;
  const at = address(BigInt.asUintN(64, number));
  return memory.mappingOf(at) === null ? null : at;
}

/** What the number in an instruction points to. It is a guess: a number can have the value of an address by chance. */
export function numberReference(instruction: Instruction, code: Code, memory: Memory): Address | null {
  const number = numberIn(instruction, memory);
  if (number === null) return null;
  if (!code.isData(number)) return code.looksLikeFunction(number) ? number : null;
  // A loop compares its register with the end of a variable, and another one can start there.
  return instruction.operation.kind === "compareRegister" || memory.isFileTable(number) ? null : number;
}

/** The address in the instruction for an access with a register, as in `[rax*8 + 0x5100]`. That only happens in an image that never moves. */
export function indexedReference({ access, operation }: Instruction, code: Code, memory: Memory): Address | null {
  const operand = access ?? (operation.kind === "address" ? operation.of : null);
  if (!memory.fixedAddress || !operand || (operand.base === null && operand.index === null) || operand.displacement <= 0n) return null;
  const at = address(operand.displacement);
  return memory.mappingOf(at) !== null && code.isData(at) && !memory.isFileTable(at) ? at : null;
}

/** The code uses something through `indexedReference`, so the address can be a bit before what it reads. */
export function isIndexed(code: Code, memory: Memory, { from, to }: Reference): boolean {
  const at = memory.addressOf(to);
  // To decode is slow, and a function can have thousands of uses.
  return memory.fixedAddress && code.isData(at) && indexedReference(code.block(from)[0]!, code, memory) === at;
}

/**
 * Where the numbers in the code point to, when it is right after the code of a function and a compiler can put another one there. Farther away,
 * a size or a flag can point to the middle of a function that nothing reached yet. After a jump that gander does not understand, it can be a label of that jump.
 */
export function numbersAfterCode(walks: Iterable<Pick<Walk, "codeNumbers">>, code: Code, functions: { startOf(position: number): number | null; walkOf(start: number): Walk }): number[] {
  const places = new Set([...walks].flatMap(({ codeNumbers }) => codeNumbers.map(({ to }) => to)));
  return [...places].filter((to) => {
    const before = code.isAligned(to) ? functions.startOf(to - 1) : null;
    return before !== null && functions.walkOf(before).computedJumps.length === 0;
  });
}

/** The numbers that turned out to be the address of a function, as what uses them. `starts`: where the functions start. */
export function referencesOfNumbers(numbers: Walk["codeNumbers"], starts: ReadonlySet<number>, code: Code, memory: Memory): References {
  return Uint32Array.from(numbers.filter(({ to }) => starts.has(to)).flatMap(({ from, to }) => [from, memory.offsetOf(code.addressOf(to))!]));
}
