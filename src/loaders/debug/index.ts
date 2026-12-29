import { hex } from "../../shared/index.ts";
import type { Diagnostic } from "../../shared/index.ts";
import { findCodeRanges } from "../image/codeRanges.ts";
import type { Image } from "../image/image.ts";
import { CallSites } from "./callSites.ts";
import type { DebugInfo } from "./debugInfo.ts";
import { LineTable } from "./lineTable.ts";
import type { TypeTable } from "./types.ts";
import type { DebugVariable } from "./variables.ts";
import { type DebugFile, describeTables, PACKAGE_SECTIONS, readModule, SECTIONS, versionOf } from "./readModule.ts";
import type { TableBytes } from "./tables.ts";
import { readSplitSections } from "../elf/debugSections.ts";

const NO_TYPES: TypeTable = { ids: [], get: () => { throw new Error("there are no types"); } };

/** More than this does not fit in the memory of the reader. */
const MAX_SIZE = 3n * 2n ** 30n;

/** The reader takes less than a third of a second for less than this. */
const MIN_SAVED = 2n ** 23n;

/** Where the tables of the reader stay for the next time that somebody opens the same program. */
export interface SavedTables {
  /** null: there are none, or they have another version. */
  read(version: string): TableBytes | null;
  write(version: string, tables: TableBytes): Promise<void>;
}

/**
 * Reads the DWARF of an image. An image without it gives an empty result. `splitFiles`: the bytes of its .dwo
 * and .dwp files. The result says which .dwo files are missing.
 */
export async function readDebugInfo(image: Image, bytes: Uint8Array, splitFiles: readonly Uint8Array[] = [], saved: SavedTables | null = null): Promise<DebugInfo> {
  const diagnostics: Diagnostic[] = [];
  const nothing = () => ({ functions: [], lines: LineTable.empty, calls: CallSites.empty, types: NO_TYPES, globals: [], missingFiles: [], diagnostics });
  const describe = (tables: TableBytes): DebugInfo => {
    const info = describeTables(tables, (variable) => !isRemoved(image, variable));
    // Not a copy, which would read all the parts.
    return Object.defineProperty(info, "diagnostics", { value: [...diagnostics, ...info.diagnostics], enumerable: true });
  };
  let total = 0n;
  const files: DebugFile[] = [];
  for (const [i, file] of [bytes, ...splitFiles].entries()) {
    const described = i === 0 ? image.debugSections.filter(({ name }) => !PACKAGE_SECTIONS.includes(name)) : readSplitSections(file);
    const sections = described.filter(({ name }) => SECTIONS.includes(name));
    if (i === 0 && !sections.some(({ name }) => name === ".debug_info")) return nothing();
    total += sections.reduce((size, section) => size + (section.compression?.size ?? section.size), 0n);
    if (total > MAX_SIZE) {
      diagnostics.push({ part: "debug information", problem: `it has more than ${hex(MAX_SIZE)} bytes, and gander cannot read that much` });
      if (i === 0) return nothing();
      break;
    }
    files.push({ bytes: file, sections });
  }

  const code = findCodeRanges(image);
  const isLarge = total >= MIN_SAVED;
  const version = isLarge && saved ? await versionOf(code, splitFiles) : null;
  const known = version === null ? null : saved!.read(version);
  if (known) return describe(known);
  try {
    const tables = await readModule(files, code, diagnostics);
    // Bun waits longer to free memory when the program uses a lot, and the analysis of the code would then need several times as much.
    if (isLarge) Bun.gc(true);
    if (version !== null && diagnostics.length === 0) await saved!.write(version, tables).catch((error: Error) => diagnostics.push({ part: "cache", problem: `the debug information cannot be saved: ${error.message}` }));
    return describe(tables);
  } catch (error) {
    if (!(error instanceof WebAssembly.RuntimeError)) throw error;
    diagnostics.push({ part: "debug information", problem: `the reader failed: ${error.message}` });
    return nothing();
  }
}

/** Linkers keep the entries of the variables that they removed, with an address where there is no section, such as 0. */
function isRemoved({ sections }: Image, { places: [first] }: DebugVariable): boolean {
  if (first?.place.kind !== "address" || sections.length === 0) return false;
  const at = first.place.address;
  return !sections.some(({ address, size }) => address !== null && at >= address && at < address + size);
}
