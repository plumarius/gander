import type { Address } from "../../shared/index.ts";

/** A number that a process has when it stops. `evaluate.ts` works it out here, and `encode.ts` writes it for our QEMU. */
export type NumberOperation =
  | { kind: "constant"; value: bigint }
  /** An address of the open file, which the process can have at another place. */
  | { kind: "inFile"; at: Address }
  /** `first` and `size`: the bytes of the 8 that it is, as `ah` is the second one of rax. */
  | { kind: "register"; name: string; first: number; size: number }
  /** How many times the process got to the places where the user wants to stop, with this one. */
  | { kind: "hit" }
  /** What is in memory there. */
  | { kind: "read"; at: NumberOperation; size: number; hasSign: boolean }
  /** The lowest bytes of a number, with a sign. */
  | { kind: "signed"; of: NumberOperation; size: number }
  | { kind: "negative"; of: NumberOperation }
  | { kind: "calculate"; operator: Calculation; left: NumberOperation; right: NumberOperation };

/** Something that is true or not when a process stops. */
export type TruthOperation =
  | { kind: "compare"; operator: Comparison; left: NumberOperation; right: NumberOperation }
  /** The text at an address, until its zero. */
  | { kind: "compareText"; operator: TextComparison; at: NumberOperation; wanted: Uint8Array }
  | { kind: "join"; operator: "&&" | "||"; left: TruthOperation; right: TruthOperation };

export const CALCULATIONS = ["+", "-", "*", "&"] as const;
export type Calculation = (typeof CALCULATIONS)[number];
export const COMPARISONS = ["==", "!=", "<", ">", "<=", ">="] as const;
export type Comparison = (typeof COMPARISONS)[number];
export const TEXT_COMPARISONS = ["==", "!=", "contains"] as const;
export type TextComparison = (typeof TEXT_COMPARISONS)[number];
