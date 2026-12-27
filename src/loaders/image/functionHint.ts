import type { Address } from "../../shared/index.ts";

/**
 * "resolver": it chooses which function an import stub calls.
 * "unwindTable" can also point to a part of a function, such as the cold part that the compiler
 * moved away, or to the import stubs.
 "pointerCheck": the program checks that a pointer goes to one of these before it calls it (Control Flow Guard).
 */
export type FunctionHintOrigin = "entry" | "symbol" | "unwindTable" | "initializer" | "finalizer" | "resolver" | "pointerCheck";

/** An address that the file says is the start of a function. */
export interface FunctionHint { address: Address; origin: FunctionHintOrigin }
