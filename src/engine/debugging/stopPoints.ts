import type { HeapUse } from "../../debugger/index.ts";
import { type Address, hex } from "../../shared/index.ts";
import type { Location } from "../project/linkScope.ts";

/** One thing that the user wants the program to stop at. `text`: what the user called it. */
export type StopPoint = { text: string } & (
  /** `at`: all its places, because a function of a static program can have two stubs. `isInLibrary`: a library can have it, and `at` is what is left when none does. */
  | { kind: "place"; at: readonly Location[]; isInLibrary: boolean }
  /** `at`: a place of a file, or an address of the process, which is the same in each run of QEMU. */
  | { kind: "write"; at: Location | Address; size: number }
  /** Next to a block of `malloc`, or in one that is free. */
  | { kind: "badUse"; how: HeapUse }
  | { kind: "call"; number: number }
);

export const placeAt = (at: Location, text = hex(at.address)): StopPoint => ({ kind: "place", text, at: [at], isInLibrary: false });

/** All that the user wants the program to stop at. */
export class StopPoints {
  constructor(readonly all: readonly StopPoint[] = []) {}

  /** Those of one kind. */
  of<Kind extends StopPoint["kind"]>(kind: Kind): (StopPoint & { kind: Kind })[] {
    return this.all.filter((point): point is StopPoint & { kind: Kind } => point.kind === kind);
  }
}
