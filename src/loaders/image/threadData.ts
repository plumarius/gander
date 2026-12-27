import type { Address } from "../../shared/index.ts";

/** The variables that each thread has its own copy of (`thread_local`). The system makes the copy from the bytes of the image. */
export interface ThreadData {
  /** The first values, in the image. The memory after them is zeros. */
  start: Address;
  initialized: bigint;
  size: bigint;
  /** From the start of the copy to the address that the thread register has, which is after it. */
  distance: bigint;
}

/** A place where the system writes how to get to a thread variable. */
export interface ThreadSlot {
  slot: Address;
  /** "image": which image has the variable. "offset": from the start of the variables of that image. "distance": from the address that the thread register has. */
  kind: "image" | "offset" | "distance";
  /** From the start of the variables of the image, or from the variable of `name`. */
  offset: bigint;
  /** The variable, when another file can have it. The first file with that name gives it to all. null: only this image has it. */
  name: string | null;
}
