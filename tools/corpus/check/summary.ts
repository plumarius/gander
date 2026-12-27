import { type DebugInfo, elfOf, type Image, type LoadResult, loadImage, readDebugInfo } from "../../../src/loaders/index.ts";
import { contentsOf, fingerprintsOf } from "./contents.ts";

/** What gander reads in a file. The numbers are for a person. */
export interface Summary {
  relocations: number;
  needed: number;
  sections: number;
  imports: number;
  functionSymbols: { static: number; dynamic: number };
  hints: number;
  unwindRecords: number;
  debug: { functions: number; types: number; lines: number; globals: number } | null;
  /** The part of the file that gander reads, and the bytes that nothing describes. */
  coverage: { decoded: number; unknown: number };
  problems: string[];
  /** Of each part of what gander reads. The numbers do not say when a name or an address is wrong, and these do. */
  fingerprints: Record<string, string>;
}

export interface Reading { summary: Summary; image: Image; bytes: Uint8Array; contents: Record<string, readonly unknown[]>; functions: DebugInfo["functions"]; globals: DebugInfo["globals"] }

/** `splitFiles`: the .dwo and .dwp files of a program. */
export async function readFile(bytes: Uint8Array, splitFiles: readonly Uint8Array[] = []): Promise<Reading | Extract<LoadResult, { kind: "unsupported" }>> {
  const result = loadImage(bytes);
  if (result.kind === "unsupported") return result;
  const { image } = result;
  const hasDebugInfo = image.debugSections.some(({ name }) => name === ".debug_info");
  const info = hasDebugInfo ? await readDebugInfo(image, result.bytes, splitFiles) : null;
  const sum = (kind: string) => Number(image.coverage.filter((range) => range.kind === kind).reduce((total, { size }) => total + size, 0n));
  const functions = (table: string) => image.symbols.filter((symbol) => symbol.table === table && (symbol.kind === "function" || symbol.kind === "resolver")).length;
  const elf = elfOf(image)!;
  const contents = contentsOf(image, info, bytes);
  return {
    image, bytes: result.bytes, contents, functions: info?.functions ?? [], globals: info?.globals ?? [],
    summary: {
      relocations: elf.relocations.length,
      needed: image.libraries.length,
      sections: image.sections.length,
      imports: image.imports.length,
      functionSymbols: { static: functions("static"), dynamic: functions("dynamic") },
      hints: image.functionHints.length,
      unwindRecords: image.functionHints.filter(({ origin }) => origin === "unwindTable").length,
      debug: info && { functions: info.functions.length, types: [...info.types.ids].length, lines: info.lines.count, globals: info.globals.length },
      coverage: { decoded: sum("decoded"), unknown: sum("unknown") },
      problems: [...image.diagnostics, ...(info?.diagnostics ?? [])].map(({ part, problem }) => `${part}: ${problem}`),
      fingerprints: fingerprintsOf(contents),
    },
  };
}
