import type { StopReason } from "../../debugger/index.ts";
import type { Import } from "../../loaders/index.ts";

/** Why an emulated function does not run now. */
export type EmulationStop =
  | { kind: "returned" }
  /** An exception goes out of the function, to the code that called it. */
  | { kind: "threw" }
  /** It needs something from another library, which is not here. */
  | { kind: "import"; import: Import; how: "call" | "data"; by?: string }
  /** `by`: the function of libc that the program called, and that did it. */
  | (StopReason & { by?: string });
