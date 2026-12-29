import type { Operand, Operation, Register } from "../../decoder/index.ts";
import type { Address } from "../../shared/index.ts";
import { type Node, offsetOf } from "./node.ts";

/** What the registers and the stack have at one point of the code. */
export interface State {
  registers: Node[];
  /** The instruction that wrote each register last. null: it depends on the path, or none did. */
  writtenBy: (Address | null)[];
  /** The values on the stack, by their offset from `rsp` at the start of the function. */
  stack: Map<number, Stored>;
}

/**
 * `writtenBy`: as for the registers. `width`: how many bytes of the value are still there, for the arguments of a call. After
 * `add qword ptr [rbp - 8], 8` it is 0, but the value stays, because its type is still true. `findSharedStack` is for the other uses.
 */
export interface Stored { value: Node; writtenBy: Address | null; width: number }

export const RSP: Register = 4;
export const RBP: Register = 5;
export const REGISTERS = 16;

export const copyState = ({ registers, writtenBy, stack }: State): State => ({ registers: [...registers], writtenBy: [...writtenBy], stack: new Map(stack) });

const isSameStored = (a: Stored | undefined, b: Stored) => a?.value === b.value && a.writtenBy === b.writtenBy && a.width === b.width;

export function isSameState(a: State, b: State): boolean {
  return a.registers.every((node, i) => node === b.registers[i] && a.writtenBy[i] === b.writtenBy[i]) && a.stack.size === b.stack.size && [...a.stack].every(([offset, stored]) => isSameStored(b.stack.get(offset), stored));
}

/** The state where several paths meet. `join` gives the value for a register or an offset that is not the same in all of them. */
export function mergeStates(states: readonly State[], join: (place: string, values: readonly Node[]) => Node): State {
  const [first, ...others] = states;
  const merged = copyState(first!);
  for (let register = 0; register < REGISTERS; register++) {
    const node = first!.registers[register]!;
    if (others.some(({ registers }) => registers[register] !== node)) merged.registers[register] = join(`register ${register}`, states.map(({ registers }) => registers[register]!));
    if (others.some(({ writtenBy }) => writtenBy[register] !== first!.writtenBy[register])) merged.writtenBy[register] = null;
  }
  for (const [offset, stored] of first!.stack) {
    // Large functions have thousands of places, and most are the same on all the paths.
    if (others.every(({ stack }) => isSameStored(stack.get(offset), stored))) continue;
    const all = states.flatMap(({ stack }) => stack.get(offset) ?? []);
    if (all.length < states.length) merged.stack.delete(offset);
    else {
      const value = all.every(({ value }) => value === stored.value) ? stored.value : join(`stack ${offset}`, all.map(({ value }) => value));
      const width = Math.min(...all.map(({ width }) => width));
      merged.stack.set(offset, { value, writtenBy: all.every(({ writtenBy }) => writtenBy === stored.writtenBy) ? stored.writtenBy : null, width });
    }
  }
  return merged;
}

/** The place in the stack that an operand means. null: it is not one, or it depends on an index. */
export function slotOf({ registers }: State, { base, index, displacement }: Operand): number | null {
  const start = base === null || index !== null ? null : offsetOf(registers[base]!);
  return start === null ? null : start + Number(displacement);
}

/** Where `rsp` points after an operation that changes it. null: the code does not say. */
export function stackAfter(state: State, operation: Operation): number | null {
  const now = offsetOf(state.registers[RSP]!);
  const moved = (by: number) => (now === null ? null : now + by);
  switch (operation.kind) {
    case "push": return moved(-8);
    case "pop": return moved(8);
    case "addNumber": return moved(Number(operation.number));
    case "address": return slotOf(state, operation.of);
    case "leave": {
      const frame = offsetOf(state.registers[RBP]!);
      return frame === null ? null : frame + 8;
    }
    // `and rsp, -16`: at the start of a function, rsp is 8 more than a multiple of 16.
    case "mask": return now === null || operation.with >= 0n ? null : Number(BigInt(now - 8) & operation.with) + 8;
    default: return null;
  }
}
