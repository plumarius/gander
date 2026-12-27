import { address } from "../../shared/index.ts";
import type { EncodedSymbol, ImageSymbol, SymbolVersion } from "../image/symbol.ts";
import type { OtherElfSymbol } from "./details.ts";
import type { ElfFile, StringTable } from "./elfFile.ts";

export const SYMBOL_SIZE = 24;

export interface ElfSymbol { name: string; type: number; binding: number; visibility: number; section: number; value: bigint; size: bigint }

export function readSymbols(file: ElfFile, what: string, offset: bigint, count: bigint, names: StringTable): ElfSymbol[] {
  return file.table({ what, offset, count, entrySize: SYMBOL_SIZE }, (view, at) => {
    const info = view.getUint8(at + 4);
    return {
      name: names.at(view.getUint32(at, true)),
      type: info & 15,
      binding: info >> 4,
      visibility: view.getUint8(at + 5) & 3,
      section: view.getUint16(at + 6, true),
      value: view.getBigUint64(at + 8, true),
      size: view.getBigUint64(at + 16, true),
    };
  });
}

const UNDEFINED_SECTION = 0;
const ABSOLUTE_SECTION = 0xfff1;
const LOCAL = 0;
const DEFAULT = 0, INTERNAL = 1, HIDDEN = 2;
const THREAD_VARIABLE = 6;
const KINDS: Record<number, ImageSymbol["kind"]> = { 0: "unknown", 1: "data", 2: "function", 10: "resolver" };

export const isUndefined = (symbol: ElfSymbol) => symbol.section === UNDEFINED_SECTION;
/** Other files can use it, and then the one that comes first is for all of them, also for this file. */
export const isShareable = ({ binding, visibility }: ElfSymbol) => binding !== LOCAL && visibility === DEFAULT;
export const symbolKind = (symbol: ElfSymbol) => KINDS[symbol.type];
/** Its value is then from the start of the thread variables of the file. */
export const isThreadVariable = ({ type }: Pick<ElfSymbol, "type">) => type === THREAD_VARIABLE;
export const isWeak = (symbol: ElfSymbol) => symbol.binding === 2;

/** Separates the names of addresses from the symbols that mean something else. */
export function describeSymbols(symbols: readonly ElfSymbol[], table: ImageSymbol["table"], versionOf: (symbol: number) => SymbolVersion | null = () => null): { named: EncodedSymbol[]; other: OtherElfSymbol[] } {
  const named: EncodedSymbol[] = [];
  const other: OtherElfSymbol[] = [];
  for (const [index, symbol] of symbols.entries()) {
    if (isUndefined(symbol)) continue;
    const { name, type, section, value, size, visibility } = symbol;
    const kind = symbolKind(symbol);
    if (kind && name !== "" && section !== ABSOLUTE_SECTION) {
      const binding = symbol.binding === LOCAL ? "local" : isWeak(symbol) ? "weak" : "global";
      named.push({ name, address: address(value), size, kind, binding, isHidden: visibility === INTERNAL || visibility === HIDDEN, table, version: versionOf(index) });
    } else {
      other.push({ name, table, type, section, value, size });
    }
  }
  return { named, other };
}
