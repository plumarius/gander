import type { Instruction, Register } from "../../decoder/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Code } from "../code/code.ts";
import { SortedPositions } from "../discovery/sorted.ts";
import { readFunction } from "../listing/instructions.ts";
import type { OpenImage } from "../openImage.ts";

const STACK_POINTER = 4;
const FRAME_POINTER = 5;
/** The bytes that one instruction uses, without those that save all the registers, and those that one byte can say. */
const MAX_WIDTH = 64;
const MAX_SMALL = 128;
const EVEX = 0x62;
const MAX_SCALE = 64;
const MIN_EVEX = 8;
const NUMBER = 4;

export const OFFSET_KINDS = ["write", "read", "address", "add"] as const;

/** Code that uses a place at an offset from a register, such as a member of a struct. */
export interface OffsetUse {
  address: Address;
  /** "write": it can read it too, as `inc` does. "address": it computes the address, for example to give it to a function. "add": it adds the offset to a register, which can be the same or only a number. */
  how: (typeof OFFSET_KINDS)[number];
  /** How many bytes it reads or writes. null: none. */
  size: number | null;
  /** The offset is the first byte of what it uses, and not in the middle. */
  isStart: boolean;
}

/** All the code that uses an offset, also when it reads or writes more bytes and the offset is in the middle of them. In order of `OFFSET_KINDS`, and then those that start there, and then of address. The stack is left out. */
export function findOffsets(open: OpenImage, offset: bigint, isWanted: (start: Address) => boolean = () => true): OffsetUse[] {
  const { code, functions } = open;
  const frames = new Map<Address, Frame | null>();
  const isStack = (register: Register, at: Address, start: Address) => {
    if (register !== FRAME_POINTER) return register === STACK_POINTER;
    if (!frames.has(start)) frames.set(start, frameOf(open, start));
    const frame = frames.get(start)!;
    const isMoved = functions.partOf(at) !== start;
    return frame !== null && (isMoved === frame.isMoved ? at > frame.at : isMoved);
  };
  const found = new Map<Address, OffsetUse>(); // two functions can share code
  for (const instruction of instructionsWith(open, offset)) {
    const use = useOf(instruction, offset);
    if (!use) continue;
    const at = code.addressOf(instruction.offset);
    const start = functions.startOf(at);
    if (start !== null && isWanted(start) && !isStack(use.register, at, start)) found.set(at, { address: at, how: use.how, size: use.size, isStart: use.isStart });
  }
  return [...found.values()].sort((a, b) => OFFSET_KINDS.indexOf(a.how) - OFFSET_KINDS.indexOf(b.how) || Number(b.isStart) - Number(a.isStart) || (a.address < b.address ? -1 : 1));
}

/** The instruction that puts the stack pointer in `rbp`, and if it is in a part that the compiler moved away. After it, `rbp` is of the stack. */
interface Frame { at: Address; isMoved: boolean }

/** null: the function uses `rbp` for other things. */
function frameOf({ code, functions }: OpenImage, start: Address): Frame | null {
  const entry = functions.at(start);
  if (entry?.kind !== "code") return null;
  // To read a function takes much longer than to look at its bytes.
  if (!entry.ranges.some(({ address, size }) => /4889e5|488bec/.test(code.bytes(code.positionOf(address)!, size).toHex()))) return null;
  for (const piece of readFunction(code, entry)) {
    if (piece.kind !== "instruction") continue;
    const { operation, offset } = piece.instruction;
    if (operation.kind !== "copy" || operation.to !== FRAME_POINTER || operation.from !== STACK_POINTER) continue;
    const at = code.addressOf(offset);
    return { at, isMoved: functions.partOf(at) !== start };
  }
  return null;
}

/** The code that can have an offset, in order. When it does not fit in one byte, only what is around its bytes: to decode all of a large program takes long. */
function* instructionsWith({ code, functions }: OpenImage, offset: bigint): Generator<Instruction, void> {
  const { ranges, references, starts } = functions.result!;
  const wanted = Number(offset);
  if (!Number.isSafeInteger(wanted)) return;
  const pairs = Array.from({ length: ranges.length / 2 }, (_, i) => ({ start: ranges[2 * i]!, end: ranges[2 * i + 1]! }));
  if (offset < 0n ? wanted >= -MAX_SMALL : wanted < MAX_WIDTH + MAX_SMALL) {
    for (const { start, end } of pairs) yield* instructionsIn(code, start, end);
    return;
  }
  // Without the start of an instruction near, the bytes can be read in more than one way.
  const known = SortedPositions.from([...references.filter((_, i) => i % 2 === 0), ...starts, ...pairs.map(({ start }) => start)]);
  for (const { start, end } of pairs) {
    const bytes = code.bytes(start, end - start);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let next = start;
    for (let i = 0; i + NUMBER <= bytes.length; i++) {
      if (start + i < next || !canHave(view, i, wanted)) continue;
      for (const instruction of instructionsIn(code, Math.max(next, known.atOrBefore(start + i)!), end)) {
        next = instruction.offset + instruction.size;
        if (next <= start + i) continue;
        yield instruction;
        break;
      }
    }
  }
}

function* instructionsIn(code: Code, start: number, end: number): Generator<Instruction, void> {
  for (let position = start; position < end;) {
    for (const instruction of code.block(position)) {
      if (position >= end) return;
      if (instruction.flow.kind === "invalid") return;
      yield instruction;
      position = instruction.offset + instruction.size;
    }
  }
}

/** The bytes from `at` on can be the offset, or the start of what has it in its middle. `sub` has it with the other sign. */
function canHave(view: DataView, at: number, wanted: number): boolean {
  const number = view.getInt32(at, true);
  return (number <= wanted && number > wanted - MAX_WIDTH) || number === -wanted || (view.getUint8(at) === EVEX && isScaled(view, at, wanted));
}

/** An instruction of AVX-512 can have the offset in one byte, as how many times the size of what it reads. It starts with 4 bytes, and then come the number of the instruction and its operand. */
function isScaled(view: DataView, at: number, wanted: number): boolean {
  if (at + MIN_EVEX > view.byteLength) return false;
  const operand = view.getUint8(at + 5);
  if (operand >> 6 !== 1) return false;
  const small = view.getInt8(at + (operand % 8 === STACK_POINTER ? 7 : 6));
  for (let size = 1; size <= MAX_SCALE; size *= 2) if (small * size <= wanted && small * size > wanted - MAX_WIDTH) return true;
  return false;
}

function useOf({ access, operation, writesMemory }: Instruction, offset: bigint): (Omit<OffsetUse, "address"> & { register: Register }) | null {
  if (access && access.base !== null && offset >= access.displacement && offset < access.displacement + BigInt(access.width)) {
    return { how: writesMemory ? "write" : "read", size: access.width, isStart: offset === access.displacement, register: access.base };
  }
  if (operation.kind === "address" && operation.of.base !== null && operation.of.displacement === offset) return { how: "address", size: null, isStart: true, register: operation.of.base };
  if (operation.kind === "addNumber" && operation.number === offset) return { how: "add", size: null, isStart: true, register: operation.register };
  return null;
}
