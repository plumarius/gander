import type { Instruction, Register } from "../../decoder/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Called } from "./called.ts";
import type { Placed } from "./convention.ts";
import type { Node } from "./node.ts";

/** What an instruction uses. */
export interface Step {
  instruction: Instruction;
  /** The registers of its operand in memory. null: it has none. */
  base: Node | null;
  index: Node | null;
  /** What `rsp` and `rbp` have before it. `offsetOf` says how far they are from `rsp` at the start of the function. */
  stack: Node;
  frame: Node;
  /** For a call: each argument, and the instruction that puts it in its register. */
  arguments: readonly (Placed & { value: Node; writtenBy: Address | null })[];
}

/** `writtenBy`: the last instruction that wrote each one. null: it depends on the path, or none did. */
export interface Registers { nodes: readonly Node[]; writtenBy: readonly (Address | null)[] }

/** To say what a value is in words. It has much more data than the rest, so only who asks for it gets it. */
export interface History {
  /** The registers before each instruction. */
  before: Map<Address, Registers>;
  /** The instruction that computes, loads or gives each value first, and where it puts it. */
  madeBy: Map<Node, { at: Address; register: Register }>;
}

export interface ValueFlow {
  steps: ReadonlyMap<Address, Step>;
  /** In the order in which the code makes them. */
  nodes: readonly Node[];
  /** The addresses of places in the stack that the code uses, by offset. */
  stackAddresses: ReadonlyMap<number, Node>;
  /** The ones of them that a call says something about. */
  claimedPlaces: ReadonlyMap<number, Node>;
  /** The offset that `rbp` has as the base of the frame. null: the function uses it for other things. */
  frame: number | null;
  /** The registers of the caller that the function keeps on the stack, by their offset from `rsp` at the start. */
  saved: ReadonlyMap<number, Register>;
  /** The registers when the function starts. */
  start: readonly Node[];
  /**
   * The values that an instruction reads from a register. The arguments of a call are not here, and also not what it only
   * keeps on the stack: a function with `...` starts so with all the registers that can have one.
   */
  read: ReadonlySet<Node>;
  /** The values that it keeps on the stack. */
  kept: ReadonlySet<Node>;
  /** The registers before each call to another function, and what it gives back. A jump to one gives back nothing here. */
  calls: ReadonlyMap<Address, { registers: readonly Node[]; result: Node | null }>;
  /** What the calls and the jumps through a register or a place in memory reach. The ones that are not known are left out. */
  called: ReadonlyMap<Address, Called>;
  /**
   * What a register had before a call that can change it, by the value that it has after. GCC reads such a register after the
   * call when it knows that the other function does not write there, so the two can be the same.
   */
  beforeCall: ReadonlyMap<Node, Node>;
  /** What the function gives back, at each place where it ends. */
  results: ReadonlyMap<Address, Node>;
  /** false: the values of a loop still changed after `MAX_ROUNDS`, which only a mistake in `followValues` can do. */
  isSettled: boolean;
}
