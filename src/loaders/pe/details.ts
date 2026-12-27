/** An export that is in another library. `to`: such as `NTDLL.RtlAllocateHeap` or `api-ms-win-core-com-l1-1-0.#12`. */
export interface Forwarder { name: string; to: string }

export interface PeDetails {
  forwarders: readonly Forwarder[];
  /** The name of each export that a program can also ask for by its number, such as `#115`. */
  numbered: ReadonlyMap<string, string>;
  /** The path that the linker had for the file with the debug information. */
  debugFile: string | null;
}
