import type { EncodedImport } from "../image/import.ts";
import { BadData } from "../badData.ts";
import { DirectoryIndex } from "./header.ts";
import numberedNames from "./numberedNames.json";
import type { PeFile } from "./peFile.ts";

const BY_NUMBER = 1n << 63n;
const WORD = 8;

/** What to call something that a library only gives a number. No name has this letter. */
export const nameOfNumber = (number: number) => `#${number}`;

/** Many programs ask `oleaut32.dll` and the libraries of sockets for a number. These never change, so the name is known: `tools/windows-types/numbers.ts`. */
const NAMES = new Map<string, Record<string, string>>(Object.entries(numberedNames));
/** `name`: as `nameOfNumber` gives it. The library still finds the function by that one. */
export const nameInLibrary = (library: string, name: string): string | undefined => (name.startsWith("#") ? NAMES.get(library.toLowerCase())?.[name.slice(1)] : undefined);

/** `isDelayed`: the program looks for them at the first call, so it can start without them. */
interface Library { name: string; names: number; slots: number; isDelayed: boolean }

/** What the image takes from other libraries, and the names of these in the order of the file. */
export function readImports(file: PeFile): { imports: EncodedImport[]; libraries: string[] } {
  const found: Library[] = [];
  const { rva: first } = file.header.directory(DirectoryIndex.imports);
  if (first > 0) file.part("imports", () => {
    let at = first;
    for (; file.u32(at + 12) !== 0; at += 20) {
      const slots = file.u32(at + 16);
      // Without a table of names, the slots have them until the system writes there.
      found.push({ name: file.text(file.u32(at + 12)), names: file.u32(at) || slots, slots, isDelayed: false });
    }
    file.claim(first, at + 20 - first, "imports");
  });
  const { rva: delayed } = file.header.directory(DirectoryIndex.delayedImports);
  if (delayed > 0) file.part("delayed imports", () => {
    let at = delayed;
    for (; file.u32(at + 4) !== 0; at += 32) found.push({ name: file.text(file.u32(at + 4)), slots: file.u32(at + 12), names: file.u32(at + 16), isDelayed: true });
    file.claim(delayed, at + 32 - delayed, "delayed imports");
  });

  const imports: EncodedImport[] = [];
  // In a damaged file, all the libraries can have the same long table.
  const most = file.bytes.length / WORD;
  for (const library of found) file.part(`imports of ${library.name}`, () => {
    for (let i = 0; ; i++) {
      const value = file.u64(library.names + i * WORD);
      if (value === 0n) return file.claim(library.names, (i + 1) * WORD, "names of imports");
      if (imports.length > most) throw new BadData();
      imports.push({
        name: value & BY_NUMBER ? nameOfNumber(Number(value & 0xffffn)) : file.text(Number(value & 0x7fffffffn) + 2),
        kind: "unknown", optional: library.isDelayed, from: { kind: "library", library: library.name }, slots: [file.addressOf(library.slots + i * WORD)],
      });
    }
  });
  return { imports, libraries: [...new Set(found.map(({ name }) => name))] };
}
