import { join } from "node:path";
import type { Diagnostic } from "../../shared/index.ts";
import type { CodeRange } from "../image/codeRanges.ts";
import type { DebugSection } from "../image/debugSection.ts";
import { CallSites } from "./callSites.ts";
import type { DebugFunction, DebugInfo } from "./debugInfo.ts";
import { LineTable, type SourceLine } from "./lineTable.ts";
import { readTypes } from "./readTypes.ts";
import { readVariables, type VariablesOfFunction } from "./readVariables.ts";
import { copyTables, Table, type TableBytes, Tables } from "./tables.ts";
import { unpackedSize, unpackInParts } from "./unpack.ts";
import type { TypeId } from "./types.ts";
import type { DebugVariable } from "./variables.ts";

/** Only for .dwp files. Nothing reads the macros, but the index of the file has them, and gimli looks for all that it has. */
export const PACKAGE_SECTIONS = [".debug_cu_index", ".debug_tu_index", ".debug_macinfo", ".debug_macro"];

/** Must match `SECTIONS` in reader/src/lib.rs. */
export const SECTIONS = [
  ".debug_info", ".debug_abbrev", ".debug_str", ".debug_line", ".debug_line_str", ".debug_str_offsets",
  ".debug_addr", ".debug_ranges", ".debug_rnglists", ".debug_aranges", ".debug_types", ".debug_loc", ".debug_loclists",
  ...PACKAGE_SECTIONS,
];

interface Exports {
  memory: WebAssembly.Memory;
  allocate(file: number, section: number, size: number): number;
  allocate_code(size: number): number;
  allocate_pdb(size: number): number;
  read(): number;
  read_pdb(): number;
}

const readReader = () => Bun.file(join(import.meta.dir, "reader/debug-reader.wasm")).bytes();
let compiled: Promise<WebAssembly.Module> | undefined;

/** Each file gets a new one, because its memory never gets smaller. */
async function openReader() {
  compiled ??= readReader().then((bytes) => WebAssembly.compile(bytes));
  const exports = (await WebAssembly.instantiate(await compiled, {})).exports as unknown as Exports;
  // What gives the place can move the memory, so `at` must exist before `memory.buffer` is read.
  // JavaScript gets the places after 2 GB as negative numbers.
  const write = (at: number, bytes: Uint8Array) => new Uint8Array(exports.memory.buffer).set(bytes, at >>> 0);
  return { ...exports, write };
}

/** A file, and the sections of it that the reader needs. */
export interface DebugFile { bytes: Uint8Array; sections: readonly DebugSection[] }

/** Changes when the reader can give something else for the same program. */
export async function versionOf(code: readonly CodeRange[], splitFiles: readonly Uint8Array[]): Promise<string> {
  const hash = new Bun.CryptoHasher("sha256").update(await readReader()).update(toBytes(code));
  for (const file of splitFiles) hash.update(new Bun.CryptoHasher("sha256").update(file).digest());
  return hash.digest("hex");
}

/**
 * Runs the reader on the sections of the program, and of its .dwo and .dwp files. It throws a WebAssembly.RuntimeError when the module fails, for
 * example because damaged data makes it use too much memory. A section whose compressed bytes are damaged is left out.
 */
export async function readModule(files: readonly DebugFile[], code: readonly CodeRange[], diagnostics: Diagnostic[]): Promise<TableBytes> {
  const { memory, allocate, allocate_code, read, write } = await openReader();
  for (const [i, { bytes, sections }] of files.entries()) for (const section of sections) {
    const place = (size: number) => allocate(i, SECTIONS.indexOf(section.name), size) >>> 0;
    let at = place(unpackedSize(section, bytes));
    try {
      for await (const part of unpackInParts(section, bytes)) {
        write(at, part);
        at += part.length;
      }
    } catch (error) {
      place(0);
      diagnostics.push({ part: section.name, problem: `the compressed bytes cannot be read: ${(error as Error).message}` });
    }
  }
  const codeBytes = toBytes(code);
  write(allocate_code(codeBytes.length), codeBytes);
  const result = read() >>> 0; // it can move the memory too
  return copyTables(memory.buffer, result);
}

/** Runs the reader on a PDB. It throws a WebAssembly.RuntimeError when the module fails. */
export async function readPdb(bytes: Uint8Array): Promise<Tables> {
  const { memory, allocate_pdb, read_pdb, write } = await openReader();
  write(allocate_pdb(bytes.length), bytes);
  const result = read_pdb() >>> 0;
  return new Tables(copyTables(memory.buffer, result));
}

const toBytes = (code: readonly CodeRange[]) => new Uint8Array(BigUint64Array.from(code.flatMap(({ start, end }) => [start, end])).buffer);

/** Describes each part when somebody asks for it: most commands on a file for Windows need nothing of the 22,000 functions of its system. `isKept`: for global variables. */
export function describeTables(bytes: TableBytes, isKept: (variable: DebugVariable) => boolean = () => true): DebugInfo {
  const tables = new Tables(bytes);
  const { rows, problems, splitFiles } = tables;
  const line = (row: number): SourceLine | null => lineOf(tables, rows.optional(row, 2), rows.number(row, 3));
  const variables = once(() => readVariables(tables));
  const functions = once(() => readFunctions(tables, variables()));
  const globals = once(() => (variables().get(null)?.locals ?? []).filter(isKept));

  return {
    get functions() { return functions(); },
    get globals() { return globals(); },
    lines: new LineTable(BigUint64Array.from({ length: rows.count }, (_, row) => rows.wide(row, 0)), line),
    calls: new CallSites(tables),
    types: readTypes(tables),
    missingFiles: Table.rows(0, splitFiles.count).map((row) => ({ folder: tables.string(splitFiles.number(row, 0)), name: tables.string(splitFiles.number(row, 1)) })),
    diagnostics: Table.rows(0, problems.count).map((row) => ({ part: "debug information", problem: tables.string(problems.number(row, 0)) })),
  };
}

function readFunctions(tables: Tables, variables: ReadonlyMap<number | null, VariablesOfFunction>): DebugFunction[] {
  const { functions, ranges } = tables;
  return Table.rows(0, functions.count).map((row) => {
    const own = variables.get(row) ?? { parameters: [], results: [], locals: [] };
    return {
      name: tables.name(functions.optional(row, 0)),
      ranges: Table.rows(functions.number(row, 3), functions.number(row, 4)).map((at) => ({ start: ranges.address(at, 0), size: ranges.wide(at, 2) - ranges.wide(at, 0) })),
      declared: lineOf(tables, functions.optional(row, 1), functions.number(row, 2)),
      returns: functions.optional(row, 5) as TypeId | null ?? (own.results.length === 1 ? own.results[0]!.type : null),
      variadic: functions.number(row, 6) === 1,
      ...own,
    };
  });
}

const lineOf = (tables: Tables, file: number | null, line: number): SourceLine | null => (file === null ? null : { file: tables.string(file), line });

function once<T>(make: () => T): () => T {
  let made: { value: T } | undefined;
  return () => (made ??= { value: make() }).value;
}
