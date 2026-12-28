import type { Address } from "../../shared/index.ts";

/** Where the value that a register had in the caller is. The offsets are from the frame address. */
export type RegisterRule =
  | { kind: "same" }
  /** The caller does not have it. For the return address: there is no caller. */
  | { kind: "lost" }
  | { kind: "stored"; offset: bigint }
  | { kind: "computed"; offset: bigint }
  | { kind: "register"; register: number }
  | { kind: "storedAtExpression"; expression: Uint8Array }
  | { kind: "expression"; expression: Uint8Array };

/** How to go from a function to its caller at one instruction. The registers have the numbers of DWARF. */
export interface CallFrame {
  /** What the stack pointer was before the call. */
  frameAddress: { register: number; offset: bigint } | { expression: Uint8Array };
  registers: ReadonlyMap<number, RegisterRule>;
  returnRegister: number;
  isSignalReturn: boolean;
  /** The bytes of arguments on the stack that an exception takes away. */
  argumentsSize: bigint;
}

/** What a file says about going up the stack, which it has for exceptions. */
export interface UnwindInfo {
  /** null: the file says nothing that is sure at this instruction. */
  frameAt(at: bigint): CallFrame | null;
  /** The code that has the same rules as an address, which is most times a function. `partOf`: the start of the function that has it, when the file says that it is only a part. */
  entryAt(at: bigint): { start: Address; size: bigint; partOf: Address | null } | null;
}
