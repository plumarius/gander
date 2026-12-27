// PROTOTYPE. What the two loaders share.
import type { Image } from "../../src/loaders/index.ts";
import { type Address, address, fileOffset } from "../../src/shared/index.ts";

/** What did not fit in `Image`, by the reason. This list is the result of the spike. */
export type Misfits = Map<string, number>;
export const note = (misfits: Misfits, what: string, count = 1) => void misfits.set(what, (misfits.get(what) ?? 0) + count);

/** Where the frame address is at an instruction. `isSure`: the source describes this instruction, and not only the body of the function. */
export interface StackRule { register: number; offset: bigint; isSure: boolean }
export interface Unwind {
  source: string;
  rule(at: bigint): StackRule | null;
  startOf(at: bigint): Address | null;
  /** From a part of a function to the start of the function, when the file says it. */
  partOf: ReadonlyMap<Address, Address>;
}

export interface Loaded { image: Image; bytes: Uint8Array; unwind: Unwind; misfits: Misfits; notes: Record<string, unknown> }

export const at = (value: bigint | number): Address => address(BigInt.asUintN(64, BigInt(value)));
export const off = (value: bigint | number) => fileOffset(BigInt(value));

/** The engine as it is calls `CallFrames.at`. This gives it the rules of another format. */
export const asCallFrames = (unwind: Unwind) => ({
  at(address: bigint) {
    const rule = unwind.rule(address);
    return rule && { frameAddress: { register: rule.register, offset: rule.offset }, registers: new Map(), returnRegister: 16, isSignalReturn: false, argumentsSize: 0n };
  },
  startOf: (address: bigint) => unwind.startOf(address),
});

/** The last item whose start is not after a value, in a sorted list. */
export function lastBefore<T>(items: readonly T[], startOf: (item: T) => bigint, value: bigint): T | undefined {
  let [low, high] = [0, items.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (startOf(items[middle]!) <= value) low = middle + 1;
    else high = middle;
  }
  return items[low - 1];
}

export const NO_ELF = { format: "elf", elf: { type: "shared", interpreter: null, needed: [], soname: null, buildId: null, relocations: [], relocationSymbols: [], otherSymbols: [] } } as const;
