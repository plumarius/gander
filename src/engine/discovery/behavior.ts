import type { Instruction, Operation, Register } from "../../decoder/index.ts";
import type { Address } from "../../shared/index.ts";
import { maskOf } from "../code/callRegisters.ts";
import type { Code } from "../code/code.ts";
import { registersRead } from "../code/registersRead.ts";
import type { Walk } from "./walk.ts";

const RSP = 4;
const RBP = 5;
const WORD = 8;

/** What one path did so far. `written` has the registers that got a value, and those that it keeps on the stack. Heights count from where `rsp` is at the start. null: gander does not know it. */
interface State { height: number | null; frame: number | null; written: number }

/** All of it is instructions that nothing else has, and it does not go to the middle of other functions. `starts`: where the known functions start. */
export function isWholeFunction({ ranges, exits, invalid }: Walk, code: Code, starts: ReadonlySet<number>, isReached: (position: number) => boolean): boolean {
  if (invalid.length > 0 || ranges.some(({ start, end }) => isReached(start) || isReached(end - 1))) return false;
  return exits.every(({ to }) => {
    if (to === null) return true;
    const position = code.positionOf(to);
    return position !== null && (starts.has(position) || !isReached(position));
  });
}

/** It calls a known function or jumps to its start, which data does not do by chance. `starts`: where the known functions start. */
export function goesToFunction({ exits }: Walk, code: Code, starts: ReadonlySet<number>): boolean {
  return exits.some(({ to }) => to !== null && starts.has(code.positionOf(to) ?? -1));
}

/**
 * The walk of a place behaves like a whole function, and not like the middle of one: it does not use a register that nobody gave a
 * value to, and when it ends, the stack is as it was at the start. A case of a switch rarely does both.
 */
export function behavesLikeFunction(walk: Walk, start: number, code: Code): boolean {
  const given = maskOf([...code.calls.arguments, RSP]);
  for (const { instruction, before, after } of steps(walk, start, code)) {
    if (usesUnknown(instruction, before, ~given) || (instruction.flow.kind === "return" && before.height)) return false;
    if (after.height !== null && after.height > 0) return false; // it took what its caller has on the stack
  }
  return true;
}

/**
 * The walk of a place uses a register that a function must keep, before it keeps it or puts a value there. So another part of the same
 * function did that, and this can be a loop, or what runs after an exception. `behavesLikeFunction` asks for more, but functions in assembly
 * can get values in the other registers.
 */
export function continuesFunction(walk: Walk, start: number, code: Code): boolean {
  const kept = 0xffff & ~code.calls.changedMask & ~(1 << RSP);
  return steps(walk, start, code).some(({ instruction, before }) => usesUnknown(instruction, before, kept));
}

/** Each instruction of a walk once, with what the path to it did. */
function* steps({ ranges, switches }: Walk, start: number, code: Code): Generator<{ instruction: Instruction; before: State; after: State }, void> {
  const cases = new Map(switches.map(({ from, targets }) => [from, targets]));
  const seen = new Set<number>();
  const queue: { position: number; state: State }[] = [{ position: start, state: { height: 0, frame: null, written: 0 } }];
  while (queue.length > 0) {
    let { position, state } = queue.pop()!;
    // The walk stopped after a call that never returns, so what is after one is not in its ranges.
    while (!seen.has(position) && ranges.some((range) => position >= range.start && position < range.end)) {
      const instruction = code.block(position)[0]!;
      const { flow, offset, size } = instruction;
      seen.add(offset);
      const before = state;
      state = stateAfter(instruction, before, code.calls.changedMask);
      yield { instruction, before, after: state };
      if (flow.kind === "jump" || flow.kind === "conditionalJump") {
        const targets: readonly Address[] = flow.to === null ? cases.get(offset) ?? [] : [flow.to];
        for (const to of new Set(targets)) queue.push({ position: code.positionOf(to) ?? -1, state });
      }
      if (flow.kind === "jump" || flow.kind === "return" || flow.kind === "stop") break;
      position = offset + size;
    }
  }
}

/** `unknown`: the registers that have no value at the start. */
function usesUnknown({ operation, access }: Instruction, { written, frame }: State, unknown: number): boolean {
  const kept = keptBy(operation, frame);
  const operand = access ?? (operation.kind === "address" ? operation.of : null);
  return registersRead(operation, operand).some((register) => register !== kept && has(unknown & ~written, register));
}

/** The register that an instruction puts on the stack, which can be a way to keep it. */
function keptBy(operation: Operation, frame: number | null): Register | null {
  if (operation.kind === "push") return operation.from;
  const isOnStack = operation.kind === "store" && (operation.at.base === RSP || (operation.at.base === RBP && frame !== null));
  return isOnStack ? operation.from : null;
}

function stateAfter({ operation, writes, flow }: Instruction, state: State, changedByCalls: number): State {
  const { height, frame } = state;
  const changed = flow.kind === "call" ? changedByCalls : writes;
  // A function that kept a register can use it. When it has no value there, that is a variable of the source without one.
  const kept = keptBy(operation, frame);
  const next: State = { height, frame, written: state.written | changed | (kept === null ? 0 : 1 << kept) };
  const plus = (from: number | null, distance: number) => (from === null ? null : from + distance);
  const heightOf = (register: Register | null) => (register === RSP ? height : register === RBP ? frame : null);
  switch (operation.kind) {
    case "push": return { ...next, height: plus(height, -WORD) };
    case "pop": return { ...next, height: operation.register === RSP ? null : plus(height, WORD), frame: operation.register === RBP ? null : frame };
    case "leave": return { ...next, height: plus(frame, WORD), frame: null };
  }
  let value: number | null = null;
  if (operation.kind === "copy") value = heightOf(operation.from);
  else if (operation.kind === "address" && operation.of.index === null) value = plus(heightOf(operation.of.base), Number(operation.of.displacement));
  else if (operation.kind === "addNumber") value = plus(heightOf(operation.register), Number(operation.number));
  if (has(changed, RSP)) next.height = value;
  if (has(changed, RBP)) next.frame = value;
  return next;
}

const has = (registers: number, register: Register) => ((registers >> register) & 1) === 1;
