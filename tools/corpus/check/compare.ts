import { elfOf } from "../../../src/loaders/index.ts";
import { compareDebugInfo } from "./compareDebug.ts";
import { compareLinked } from "./compareLinked.ts";
import { number, run } from "./llvm.ts";
import type { Reading } from "./summary.ts";

/** LLVM writes these when it cannot read a name or its version. */
const NO_NAME = /^<\?>$|<corrupt>/;

/** What gander and LLVM say differently about a file. `llvm`: the folder of its programs. LLVM does not read the other files of a split one, and it gives no addresses to an object. */
export async function compareWithLlvm(path: string, reading: Reading, llvm: string, isSplit: boolean): Promise<string[]> {
  return (await Promise.all([compareTables(path, reading, llvm), compareUnwindRecords(path, reading, llvm), isSplit || reading.image.type === "object" ? [] : compareDebugInfo(path, reading, llvm), compareLinked(path, reading)])).flat();
}

async function compareTables(path: string, { image, summary }: Reading, llvm: string): Promise<string[]> {
  const text = await run([`${llvm}/llvm-readelf`, "--elf-output-style=JSON", "--sections", "--dynamic-table", "--relocs", "--dyn-symbols", "--symbols", path]);
  let file: any;
  try {
    [file] = JSON.parse(text.replace(/(?<="Addend":)\d{16,}/g, '"$&"')); // more digits than a number of JavaScript has
  } catch {
    return ["llvm-readelf cannot read the file"];
  }
  const differences: string[] = [];
  const compare = (what: string, theirs: number, ours: number) => {
    if (theirs !== ours) differences.push(`${what}: LLVM ${theirs}, gander ${ours}`);
  };
  const sections: any[] = (file.Sections ?? []).map((entry: any) => entry.Section);
  // In an object file each number counts from the start of its section, and gander gives the sections an address.
  const isObject = image.type === "object";
  const start = (index: number) => (isObject ? image.sections[index - 1]?.address ?? 0n : 0n);
  // Relocations of sections that are not in memory are only for the linker. prelink adds the ones in .gnu.conflict, for a faster start.
  const inMemory = new Set(sections.filter(({ Flags, Name }) => Flags.Value & 2 && Name.Name !== ".gnu.conflict").map(({ Index }) => Index));
  const targets = new Map<number, number>(sections.map(({ Index, Info }) => [Index, Info]));
  const relocations: any[] = (file.Relocations ?? []).flatMap((table: any) => {
    const target = isObject ? targets.get(table.SectionIndex)! : table.SectionIndex;
    if (sections.length > 0 && !inMemory.has(target)) return [];
    return (table.Relocs ?? []).map(({ Relocation }: any) => ({ ...Relocation, Offset: BigInt(Relocation.Offset) + start(target) }));
  });
  compare("relocations", relocations.length, summary.relocations);
  compare("sections", sections.filter(({ Type }) => Type.Value !== 0).length, image.sections.filter(({ name }) => !name.startsWith("(")).length);
  compare("needed libraries", (file.DynamicSection ?? []).filter((entry: any) => entry.Type === "NEEDED").length, summary.needed);
  const defined = (symbols: any[] | undefined) => (symbols ?? []).map((entry) => entry.Symbol ?? entry)
    .filter(({ Type, Section, Name }) => (Type.Value === 2 || Type.Value === 10) && Section.Value !== 0 && Section.Value !== 0xfff1 && Name.Name !== "");
  compare("static function symbols", defined(file.Symbols).length, summary.functionSymbols.static);
  compare("dynamic function symbols", defined(file.DynamicSymbols).length, summary.functionSymbols.dynamic);

  // The numbers can be the same when the values are not.
  const { relocations: ours } = elfOf(image)!;
  if (relocations.length === ours.length) {
    const theirs = relocations.map(({ Offset, Type, Addend }) => [Offset, Type.Value, ...(Addend === undefined ? [] : [Addend])].map(number).join(" "));
    // The packed ones have their addend in the memory that they change. gander reads it, and LLVM does not.
    differences.push(...onlyIn("relocations", theirs, ours.flatMap(({ address, type, addend }) => [[address, type, addend], [address, type]].map((values) => values.map(number).join(" ")))));
  }
  for (const [table, theirs] of [["static", file.Symbols], ["dynamic", file.DynamicSymbols]] as const) {
    const functions = image.symbols.filter((symbol) => symbol.table === table && (symbol.kind === "function" || symbol.kind === "resolver"));
    if (defined(theirs).length !== functions.length) continue;
    const names = defined(theirs).filter(({ Name }) => !NO_NAME.test(Name.Name)).map(({ Name, Value, Size, Section }) => [number(BigInt(Value) + start(Section.Value)), number(Size), Name.Name].join(" "));
    differences.push(...onlyIn(`${table} function symbols`, names, functions.map(({ name, address, size, version }) => (
      [number(address), number(size), version ? `${name}${version.isDefault ? "@@" : "@"}${version.name}` : name].join(" ")))));
  }
  if (image.sections.length === 0 && sections.length === 0) return differences.filter((text) => !text.startsWith("static"));
  return differences;
}

function onlyIn(what: string, theirs: readonly string[], ours: readonly string[]): string[] {
  const known = new Set(ours);
  const missing = theirs.filter((entry) => !known.has(entry));
  return missing.length === 0 ? [] : [`${what} with other values: ${missing.length}, such as ${missing[0]}`];
}

/** Compares how many pieces of code have an unwind record. A file with only debug information has none to compare. */
async function compareUnwindRecords(path: string, { image, summary }: Reading, llvm: string): Promise<string[]> {
  if (!image.sections.some(({ name, offset }) => name === ".eh_frame" && offset !== null)) return [];
  // LLVM also prints .debug_frame, which comes first.
  const records = (await run([`${llvm}/llvm-dwarfdump`, "--eh-frame", path])).split(".eh_frame contents:")[1] ?? "";
  const theirs = records.match(/^[0-9a-f]+ [0-9a-f]+ [0-9a-f]+ FDE /gm)?.length ?? 0;
  return theirs === summary.unwindRecords ? [] : [`unwind records: LLVM ${theirs}, gander ${summary.unwindRecords}`];
}
