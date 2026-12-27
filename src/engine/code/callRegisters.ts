import type { Register } from "../../decoder/index.ts";
import type { Platform } from "../../loaders/index.ts";

/** What a call of C does with the general registers. */
export interface CallRegisters {
  /** The registers of the first arguments, in order. */
  arguments: readonly Register[];
  /** The registers that a function may change without giving them back. */
  changedByCalls: readonly Register[];
  /** The same, with one bit for each register, as in the `writes` of an instruction. */
  changedMask: number;
}

export const maskOf = (registers: readonly Register[]) => registers.reduce((mask, register) => mask | (1 << register), 0);

const describe = (inOrder: readonly Register[], others: readonly Register[]): CallRegisters => {
  const changedByCalls = [...inOrder, ...others].sort((a, b) => a - b);
  return { arguments: inOrder, changedByCalls, changedMask: maskOf(changedByCalls) };
};

export const CALL_REGISTERS: Record<Platform["convention"], CallRegisters> = {
  /** rdi, rsi, rdx, rcx, r8 and r9, and then rax, r10 and r11. */
  systemV: describe([7, 6, 2, 1, 8, 9], [0, 10, 11]),
  /** rcx, rdx, r8 and r9, and then rax, r10 and r11. A function gives rsi and rdi back. */
  windows: describe([1, 2, 8, 9], [0, 10, 11]),
};
