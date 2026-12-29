import type { OpenImage } from "../openImage.ts";
import type { Address } from "../../shared/index.ts";
import type { Origin } from "./evidence.ts";
import type { Typed } from "./typed.ts";

/** How the program gets a value. It is what the type of the value can come from. */
export type Source =
  | { kind: "unknown" }
  /** `rsp` at the start of the function, plus an offset. */
  | { kind: "stackAddress"; offset: number }
  /** What was at a place of the stack that the code did not write itself. */
  | { kind: "stackSlot"; offset: number }
  | { kind: "globalAddress"; at: Address }
  | { kind: "global"; at: Address; width: number }
  /** `scaled`: the program also adds `index` times this number. */
  | { kind: "load"; base: Node; offset: number; index: Node | null; scaled: number | null; width: number }
  | { kind: "address"; base: Node; offset: number; index: Node | null; scaled: number | null }
  /** `of` times a fixed number, as in an index into a table. */
  | { kind: "times"; of: Node; by: bigint }
  /** `xor eax, eax`, or what the code puts on the stack without a register. */
  | { kind: "number"; value: bigint }
  /** One of several values, that come from different paths. */
  | { kind: "oneOf"; values: Set<Node> };

/** What a function that takes or returns a value says about its type. */
export interface Claim extends Typed { origin: Origin }

/** Where the type of a value comes from. */
export interface Provenance {
  origin: Origin;
  /** Only a caller of the function says it, so for the other callers it can be something else. */
  isFromCaller: boolean;
}

/** A value of the program. A copy of it is the same node, so what we learn about one is true for all. */
export interface Node {
  source: Source;
  /** What the functions that take or return it say, in the order of the code. */
  claims: Claim[];
  /** The variable that has it, from the debug information. */
  name: string | null;
  declared: Claim | null;
  /** The first place of the stack that the code reads it from. */
  slot: number | null;
  /** null: not known. */
  type: Typed | null;
  /** The type of what is at the address, when the value is one. It can be known without a type for the address. */
  target: Typed | null;
  /** null: the type is not known, or it is the one of a global or a local variable. */
  provenance: Provenance | null;
}

export const createNode = (source: Source = { kind: "unknown" }): Node => ({ source, claims: [], name: null, declared: null, slot: null, type: null, target: null, provenance: null });

/** For the address of a place of the stack, how far it is from `rsp` at the start of the function. null: it is something else. */
export const offsetOf = ({ source }: Node) => (source.kind === "stackAddress" ? source.offset : null);

export function readGlobal({ memory, variables }: OpenImage, at: Address, width: number): Source {
  // The linker makes places with the address of a variable, so that the code of a library does not have it.
  return memory.hasPointer(at) && !memory.canChange(at) && variables.at(at) === null ? { kind: "globalAddress", at: memory.readPointer(at)! } : { kind: "global", at, width };
}

/** How many values to look at for one call. With many `if` before it there can be a lot of paths. */
export const MAX_VALUES = 500;

/** The values that come together in one, on all the paths. null: there are too many. */
export function plainValues(node: Node): Node[] | null {
  const seen = new Set([node]);
  for (const { source } of seen) {
    if (seen.size > MAX_VALUES) return null;
    if (source.kind === "oneOf") for (const value of source.values) seen.add(value);
  }
  return [...seen].filter(({ source }) => source.kind !== "oneOf");
}
