import type { Address } from "../../shared/index.ts";
import type { ImageSymbol } from "../image/symbol.ts";
import type { ElfSymbol } from "./symbols.ts";

/** The types of x86-64 that write an address in the same image: a fixed one, and the one that a function chooses. */
export const RELATIVE = 8;
export const CHOSEN = 37;

/** The ones that write the address of a symbol: 64, GLOB_DAT and JUMP_SLOT. */
export const WRITES_ADDRESS = new Set([1, 6, 7]);

export interface ElfRelocation { address: Address; type: number; symbol: number; addend: bigint }

/** A symbol whose value is not an address, such as a thread variable or the name of a source file. */
export interface OtherElfSymbol { name: string; table: ImageSymbol["table"]; type: number; section: number; value: bigint; size: bigint }

export interface ElfDetails {
  interpreter: string | null;
  /** In the order of the tables. */
  relocations: readonly ElfRelocation[];
  /** The symbols that `relocations` count in. */
  relocationSymbols: readonly Pick<ElfSymbol, "name" | "size">[];
  otherSymbols: readonly OtherElfSymbol[];
}
