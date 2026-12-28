import type { Address } from "../../shared/index.ts";

/** An export that is in another library. `to`: such as `NTDLL.RtlAllocateHeap` or `api-ms-win-core-com-l1-1-0.#12`. */
export interface Forwarder { name: string; to: string }

/** The variables that each thread has. `start`: their first values. After them, `zeros` bytes more. `index`: where the system writes the number that the code uses to find them. */
export interface PeThreadData { start: Address; size: number; zeros: number; index: Address }

export interface PeDetails {
  /** null: it has none. */
  threadData: PeThreadData | null;
  forwarders: readonly Forwarder[];
  /** The name of each export that a program can also ask for by its number, such as `#115`. */
  numbered: ReadonlyMap<string, string>;
  /** The path that the linker had for the file with the debug information. */
  debugFile: string | null;
}
