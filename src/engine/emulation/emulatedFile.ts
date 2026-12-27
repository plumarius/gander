import { type Address, address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";

/** A program or one of its libraries. `name`: such as `libz.so.1`, for what is in it. */
export interface ProgramFile { open: OpenImage; name: string }

/** A file in the memory of the emulated program. */
export class EmulatedFile {
  constructor(
    readonly open: OpenImage, readonly name: string,
    /** The distance from the addresses of the file to those of the program. */
    readonly base: bigint,
    /** Where the copy of its thread variables starts. null: it has none. */
    readonly threadStart: Address | null,
    /** What each function that chooses gives back, with the addresses of the file. */
    readonly chosen: ReadonlyMap<Address, Address>,
  ) {}

  /** The address in the file. null: it is not in it. */
  toImage(at: bigint): Address | null {
    const found = address(at - this.base);
    return this.open.memory.mappingOf(found) ? found : null;
  }

  toProgram(at: Address): Address {
    return address(at + this.base);
  }
}
