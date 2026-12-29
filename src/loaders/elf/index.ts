import { type Address, address } from "../../shared/index.ts";
import { computeCoverage } from "../coverage/coverage.ts";
import type { FunctionHint } from "../image/functionHint.ts";
import type { Image } from "../image/image.ts";
import type { Mapping } from "../image/mapping.ts";
import { LINUX } from "../image/platform.ts";
import type { EncodedSymbol } from "../image/symbol.ts";
import { withSourceNames } from "../names/sourceNames.ts";
import type { LoadResult } from "../loadImage.ts";
import { CHOSEN } from "./details.ts";
import { readConstructors } from "./constructors.ts";
import { type Dynamic, DynamicTag, readDynamic } from "./dynamic.ts";
import { readDynamicSymbols } from "./dynamicSymbols.ts";
import { ElfFile } from "./elfFile.ts";
import { readGoFunctions } from "./goFunctions.ts";
import { type ElfHeader, readHeader } from "./header.ts";
import { describeDebugSections } from "./debugSections.ts";
import { describeCopies, describeImports, describePointers, findVariableSlots } from "./imports.ts";
import { readBuildId } from "./notes.ts";
import { linkObject } from "./object/linkObject.ts";
import { readRelocations } from "./relocations.ts";
import { describeSections, type ElfSection, hasOnlyDebugInfo, readSections } from "./sections.ts";
import { readMappings, readSealed, readSegments, type Segment, SegmentType } from "./segments.ts";
import { readStaticSymbols } from "./staticSymbols.ts";
import { describeSymbols } from "./symbols.ts";
import { describeThreadSlots, readThreadData } from "./threadData.ts";
import { readUnwindRecords } from "./unwindRecords.ts";
import { readUnwindTable } from "./unwindTable.ts";
import { readSymbolVersions } from "./versions.ts";

const X86_64 = 62;
const TYPES: Record<number, Image["type"]> = { 1: "object", 2: "executable", 3: "shared" };

/** The names in a .dwo or a .dwp file. */
const SPLIT_DEBUG = /^\.debug_.*\.dwo$/;

export const isElf = (bytes: Uint8Array) => bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46;

export function loadElf(bytes: Uint8Array): LoadResult {
  if (bytes[4] !== 2 || bytes[5] !== 1) return { kind: "unsupported", reason: "only 64-bit little-endian ELF files are supported" };
  const original = new ElfFile(bytes);
  const header = readHeader(original);
  if (!header) return { kind: "unsupported", reason: "the ELF header is not complete" };
  const type = TYPES[header.type];
  if (header.machine !== X86_64) return { kind: "unsupported", reason: `ELF machine ${header.machine} is not supported` };
  if (!type) return { kind: "unsupported", reason: `ELF type ${header.type} is not supported` };

  const headers = readSections(original, header);
  if (headers.some(({ name }) => SPLIT_DEBUG.test(name)) && !headers.some(({ name }) => name === ".debug_info" || name === ".text")) return { kind: "unsupported", reason: "it only has debug information. Open the program that was built with it" };
  const staticSymbols = readStaticSymbols(original, headers);
  const linked = type === "object" ? linkObject(original, headers, staticSymbols) : null;
  const file = linked?.file ?? original;
  const elfSections = linked?.sections ?? headers;
  const segments = linked?.segments ?? readContent(file, header, elfSections);
  const mappings = readMappings(file, segments);
  const sealed = readSealed(segments);
  // The file has the bytes of a section where its header says, also when `linkObject` needed them without compression.
  const sections = describeSections(original, elfSections.map((section, i) => (headers[i] ? { ...headers[i], address: section.address } : section)));
  const dynamic = readDynamic(file, segments, mappings);
  const relocations = linked?.relocations ?? readRelocations(file, dynamic, mappings, elfSections);
  const dynamicSymbols = readDynamicSymbols(file, dynamic, elfSections, relocations);
  const versions = readSymbolVersions(file, dynamic, dynamicSymbols.length);
  const fromStatic = describeSymbols(linked?.symbols ?? staticSymbols, "static");
  const fromDynamic = describeSymbols(dynamicSymbols, "dynamic", versions.versionOf);
  const written = [...fromStatic.named, ...fromDynamic.named];
  const known = new Set(written.map(({ address }) => address));
  const go = readGoFunctions(file, elfSections, mappings, relocations);
  const symbols = [...written, ...go.symbols.filter(({ address }) => !known.has(address))];
  const { starts, extents, guardedCode, handlerSlots } = readUnwindRecords(file, mappings, readUnwindTable(file, segments, mappings, elfSections));
  const choices = relocations.flatMap(({ address: slot, type, addend }) => (type === CHOSEN ? [{ slot, resolver: address(BigInt.asUintN(64, addend)) }] : []));
  const threadData = readThreadData(segments);
  const pointers = linked?.pointers ?? describePointers(dynamicSymbols, relocations, elfSections);
  const entry = header.entry === 0n ? null : address(header.entry);
  const soname = dynamic.value(DynamicTag.soname);

  return { kind: "loaded", bytes: file.bytes, image: {
    platform: LINUX,
    type,
    ownName: soname === null ? null : dynamic.strings.at(Number(soname)),
    libraries: dynamic.all(DynamicTag.needed).map((name) => dynamic.strings.at(Number(name))),
    buildId: readBuildId(file, segments, elfSections),
    entry,
    mappings,
    sealed,
    variableSlots: findVariableSlots(linked?.symbols ?? dynamicSymbols, relocations, elfSections, mappings, sealed),
    fixedAddress: type !== "shared", // the code of an object can have the addresses that `linkObject` gave
    sections,
    symbols: withSourceNames(symbols),
    imports: withSourceNames(linked?.imports ?? describeImports(dynamicSymbols, relocations, versions.libraryOf)),
    functionHints: collectHints(entry, dynamic, symbols, type === "object" ? labelsOfCode(symbols, mappings) : [], choices, starts),
    codeExtents: [...extents, ...symbols.filter(({ kind, size }) => kind === "function" && size > 0n).map(({ address: start, size }) => ({ start, size }))],
    guardedCode,
    handlerSlots,
    conventions: go.conventions,
    pointers,
    choices,
    constructors: readConstructors(file, dynamic, elfSections, mappings, pointers),
    copies: describeCopies(dynamicSymbols, relocations),
    threadData,
    threadSlots: describeThreadSlots(dynamicSymbols, relocations),
    debugSections: describeDebugSections(file, elfSections),
    details: { format: "elf", elf: {
      interpreter: readInterpreter(file, segments),
      relocations,
      relocationSymbols: linked?.symbols.map(({ name, section, size }) => ({ name: name || (elfSections[section]?.name ?? ""), size })) ?? dynamicSymbols,
      otherSymbols: [...fromStatic.other, ...fromDynamic.other],
    } },
    coverage: computeCoverage(bytes, file.claims.filter(({ offset }) => offset < BigInt(bytes.length))),
    diagnostics: file.diagnostics,
  } };
}

/** The segments, without the bytes that are only in the file of the program. */
function readContent(file: ElfFile, header: ElfHeader, sections: readonly ElfSection[]): Segment[] {
  const segments = readSegments(file, header);
  if (!hasOnlyDebugInfo(sections)) return segments;
  file.report("file", "it only has debug information. The code and the data are in the file of the program");
  return segments.filter(({ type }) => type === SegmentType.load).map((segment) => ({ ...segment, fileSize: 0n }));
}

function readInterpreter(file: ElfFile, segments: readonly Segment[]): string | null {
  const segment = segments.find(({ type }) => type === SegmentType.interpreter);
  return segment ? file.strings("interpreter", segment.offset, segment.fileSize).at(0) : null;
}

function collectHints(entry: Address | null, dynamic: Dynamic, symbols: readonly EncodedSymbol[], labels: readonly EncodedSymbol[], choices: Image["choices"], unwindStarts: readonly Address[]): FunctionHint[] {
  const initializer = dynamic.value(DynamicTag.initializer);
  const finalizer = dynamic.value(DynamicTag.finalizer);
  const hints: FunctionHint[] = [];
  if (entry !== null) hints.push({ address: entry, origin: "entry" });
  if (initializer !== null) hints.push({ address: address(initializer), origin: "initializer" });
  if (finalizer !== null) hints.push({ address: address(finalizer), origin: "finalizer" });
  for (const symbol of symbols) {
    if (symbol.kind === "function" || symbol.kind === "resolver") hints.push({ address: symbol.address, origin: "symbol" });
  }
  for (const label of labels) hints.push({ address: label.address, origin: "symbol" });
  for (const { resolver } of choices) hints.push({ address: resolver, origin: "resolver" });
  for (const start of unwindStarts) hints.push({ address: start, origin: "unwindTable" });
  return hints;
}

/** Assembly often does not say that a name is a function. In an object nothing else leads to that code. A label that is not global can be inside a function. */
function labelsOfCode(symbols: readonly EncodedSymbol[], mappings: readonly Mapping[]): EncodedSymbol[] {
  return symbols.filter(({ kind, binding, address: at }) => kind === "unknown" && binding !== "local"
    && mappings.some(({ address: start, size, permissions }) => permissions.execute && at >= start && at < start + size));
}
