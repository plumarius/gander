import type { Register } from "../../decoder/index.ts";

/** What a call does with the general registers. */
export interface CallRegisters {
  /** The registers of the first arguments, in order. */
  arguments: readonly Register[];
  /** The registers that a function may change without giving them back. */
  changedByCalls: readonly Register[];
}

/** C and C++ on Linux: the arguments are in rdi, rsi, rdx, rcx, r8 and r9. A call can change these, rax, r10 and r11. */
export const SYSTEM_V: CallRegisters = { arguments: [7, 6, 2, 1, 8, 9], changedByCalls: [0, 1, 2, 6, 7, 8, 9, 10, 11] };

/** One bit for each register, as in the `writes` of an instruction. */
export const maskOf = (registers: readonly Register[]) => registers.reduce((mask, register) => mask | (1 << register), 0);
