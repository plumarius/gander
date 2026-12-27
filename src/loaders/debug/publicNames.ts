import { address } from "../../shared/index.ts";
import type { Image } from "../image/image.ts";
import type { EncodedSymbol } from "../image/symbol.ts";
import { withSourceNames } from "../names/sourceNames.ts";
import { buildIdOf } from "../pe/buildId.ts";
import { readPdb } from "./readModule.ts";
import { Table, type Tables } from "./tables.ts";

/** The places of the imports, and the texts of the program. The image already says both. */
const KNOWN = /^(__imp_|\?\?_C@)/;

/** Adds the names of a PDB to an image. A PDB of another build adds nothing. */
export async function addPublicNames(image: Image, name: string, pdb: Uint8Array): Promise<Image> {
  const problem = (text: string): Image => ({ ...image, diagnostics: [...image.diagnostics, { part: name, problem: text }] });
  let tables: Tables;
  try {
    tables = await readPdb(pdb);
  } catch (error) {
    if (!(error instanceof WebAssembly.RuntimeError || error instanceof RangeError)) throw error;
    return problem(`the reader failed: ${error.message}`);
  }
  if (tables.bytes.length > 0 && buildIdOf(tables.bytes) !== image.buildId) return problem("it is from another build of the program, so gander does not use it");
  const diagnostics = Table.rows(0, tables.problems.count).map((row) => ({ part: name, problem: tables.string(tables.problems.number(row, 0)) }));
  const symbols = withSourceNames(describeSymbols(image, tables));
  return {
    ...image, symbols: [...image.symbols, ...symbols], diagnostics: [...image.diagnostics, ...diagnostics],
    functionHints: [...image.functionHints, ...symbols.filter(({ kind }) => kind === "function").map(({ address }) => ({ address, origin: "symbol" }) as const)],
  };
}

function describeSymbols({ sections, symbols: known }: Image, tables: Tables): EncodedSymbol[] {
  const exported = new Set(known.map(({ name, address }) => `${name} ${address}`));
  return Table.rows(0, tables.symbols.count).flatMap((row) => {
    const [name, section] = [tables.string(tables.symbols.number(row, 0)), sections[tables.symbols.number(row, 1) - 1]];
    if (!section || KNOWN.test(name)) return [];
    const at = address(section.address! + BigInt(tables.symbols.number(row, 2)));
    if (exported.has(`${name} ${at}`)) return [];
    // Assembly can leave out that something in the code is a function.
    const kind = tables.symbols.number(row, 3) === 1 ? "function" : section.hasCode ? "unknown" : "data";
    return [{ name, address: at, size: 0n, kind, binding: "global", isHidden: false, table: "static", version: null }];
  });
}
