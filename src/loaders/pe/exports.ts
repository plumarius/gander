import type { EncodedSymbol } from "../image/symbol.ts";
import type { Forwarder } from "./details.ts";
import { DirectoryIndex, SectionFlag } from "./header.ts";
import { nameOfNumber } from "./imports.ts";
import type { PeFile } from "./peFile.ts";

export interface Exports { ownName: string | null; symbols: EncodedSymbol[]; forwarders: Forwarder[]; /** Those that also have a name, by the name of their number. */ numbered: Map<string, string> }

/** What the image gives to others. Each thing has a number, and most have a name. */
export function readExports(file: PeFile): Exports {
  const found: Exports = { ownName: null, symbols: [], forwarders: [], numbered: new Map() };
  const { rva: start, size } = file.header.directory(DirectoryIndex.exports);
  if (start > 0) file.part("exports", () => {
    found.ownName = file.text(file.u32(start + 12));
    const [first, count, namedCount, places, namePlaces, indexPlaces] = [16, 20, 24, 28, 32, 36].map((offset) => file.u32(start + offset)) as [number, number, number, number, number, number];
    const names = new Map<number, string[]>();
    for (let i = 0; i < namedCount; i++) {
      const index = file.u16(indexPlaces + i * 2);
      const name = file.text(file.u32(namePlaces + i * 4));
      const known = names.get(index);
      if (known) known.push(name);
      else names.set(index, [name]);
    }
    for (let i = 0; i < count; i++) {
      const rva = file.u32(places + i * 4);
      if (rva === 0) continue; // nothing has this number
      const number = nameOfNumber(first + i);
      const known = names.get(i);
      if (known) found.numbered.set(number, known[0]!);
      for (const name of known ?? [number]) {
        // Instead of code, it has the name of the same thing in another library.
        if (rva >= start && rva < start + size) found.forwarders.push({ name, to: file.text(rva) });
        else found.symbols.push({
          name, address: file.addressOf(rva), size: 0n, kind: (file.sectionAt(rva)?.flags ?? 0) & SectionFlag.execute ? "function" : "data",
          binding: "global", isHidden: false, table: "dynamic", version: null,
        });
      }
    }
    file.claim(start, size, "exports");
  });
  return found;
}
