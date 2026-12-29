import type { Instruction, Register } from "../../decoder/index.ts";
import { numberReference } from "../discovery/numberReference.ts";
import type { OpenImage } from "../openImage.ts";
import type { Placed } from "./convention.ts";
import { offsetOf, type Source } from "./node.ts";
import { RETURN_ADDRESS } from "./stackRule.ts";
import { RSP, slotOf, type State, type Stored } from "./state.ts";
import { pointedBy, sizeOfTyped } from "./typed.ts";
import type { Step } from "./valueFlow.ts";

/** Of a register, which is the most that one place has. */
const WORD = 8;
/** Of a vector register. */
const LARGE = 64;
const RCX: Register = 1;
const RSI: Register = 6;
const RDI: Register = 7;

/** What an instruction puts on the stack, when it does not copy a register. */
export function sourceOfStored({ code, memory }: OpenImage, state: State, instruction: Instruction): Source {
  const at = numberReference(instruction, code, memory);
  if (at !== null) return { kind: "globalAddress", at };
  const value = numberStored(state, instruction);
  return value === null ? { kind: "unknown" } : { kind: "number", value };
}

/** MSVC writes 0 with `and` and -1 with `or`, because they are shorter than `mov`. */
function numberStored({ registers }: State, { operation, arithmetic }: Instruction): bigint | null {
  if (operation.kind === "store" || operation.kind === "push") return operation.number;
  if (arithmetic?.left.kind !== "memory") return null;
  const { operator, right, width } = arithmetic;
  const source = right.kind === "register" ? registers[right.register]!.source : right;
  if (source.kind !== "number") return null;
  const { value } = source;
  return (operator === "and" && value === 0n) || (operator === "or" && BigInt.asIntN(width * 8, value) === -1n) ? value : null;
}

/** The register that gets 0, as in `xor eax, eax`. With fewer than 4 bytes, the rest of the register stays. */
export function registerWithZero({ arithmetic }: Instruction): Register | null {
  if (!arithmetic || (arithmetic.operator !== "xor" && arithmetic.operator !== "subtract") || arithmetic.width < 4) return null;
  const { left, right, to } = arithmetic;
  return left.kind === "register" && right.kind === "register" && left.register === right.register ? to : null;
}

/** The bytes of the stack that an instruction writes, from the registers before it. null: it does not write there, or not at one place. Those of a push are below. */
export function placeWritten(state: State, { writesMemory, access, writes, memory }: Instruction): { slot: number; width: number } | null {
  if (!writesMemory) return null;
  const changes = (register: Register) => ((writes >> register) & 1) === 1;
  // `stos` and `movs` write at rdi and move it. With `rep` they count with rcx, and the code does not always say how much it has.
  if (changes(RDI) && memory === null && (access === null || access.base === RDI || (access.base === RSI && changes(RSI)))) {
    const slot = offsetOf(state.registers[RDI]!);
    return slot === null ? null : { slot, width: changes(RCX) ? Infinity : WORD };
  }
  const slot = access && slotOf(state, access);
  return slot === null ? null : { slot, width: access!.width };
}

/** The values that were there only keep the bytes before the write. The states of other blocks have the same objects, so they do not change. */
export function writeOver({ stack }: State, from: number, width: number): void {
  const cut = (offset: number, stored: Stored) => {
    if (offset < from + width && offset + stored.width > from) stack.set(offset, { ...stored, width: Math.max(0, from - offset) });
  };
  if (width > LARGE) for (const [offset, stored] of stack) cut(offset, stored);
  else for (let offset = from - WORD + 1; offset < from + width; offset++) if (stack.has(offset)) cut(offset, stack.get(offset)!);
}

/**
 * The ones on the stack start where `rsp` is before the call. A jump to another function has the return address there already.
 * What the code did not write there itself is not one.
 */
export function argumentsAt({ registers, writtenBy, stack }: State, { flow }: Instruction, all: readonly Placed[]): Step["arguments"] {
  const now = offsetOf(registers[RSP]!);
  const top = now === null || flow.kind === "call" ? now : now + RETURN_ADDRESS;
  return all.flatMap((argument) => {
    const { place } = argument;
    if ("register" in place) return { ...argument, value: registers[place.register]!, writtenBy: writtenBy[place.register]!, width: WORD };
    const stored = top === null ? undefined : stack.get(top + place.stack);
    return stored && stored.width > 0 ? { ...argument, ...stored } : [];
  });
}

/** A call can write where one of its arguments points. */
export function forgetWhatCallsWrite({ stack }: State, { arguments: all }: Step): void {
  for (const { type, value } of all) {
    const from = offsetOf(value);
    if (from === null) continue;
    const target = type && pointedBy(type);
    const end = from + ((target && sizeOfTyped(target)) ?? WORD);
    for (const offset of stack.keys()) if (offset >= from && offset < end) stack.delete(offset);
  }
}
