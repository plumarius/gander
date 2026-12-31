import { fileOffset } from "../../shared/index.ts";
import { BadData } from "../badData.ts";
import { computeCoverage } from "../coverage/coverage.ts";
import type { FunctionHint } from "../image/functionHint.ts";
import type { Mapping } from "../image/mapping.ts";
import type { Section } from "../image/section.ts";
import type { UnwindInfo } from "../image/unwindInfo.ts";
import type { LoadResult } from "../loadImage.ts";
import { withSourceNames } from "../names/sourceNames.ts";
import { CodeRules } from "./codeRules.ts";
import { readExports } from "./exports.ts";
import { DirectoryIndex, type PeHeader, type PeSection, readHeader, SectionFlag, startOfHeader } from "./header.ts";
import { nameInLibrary, readImports } from "./imports.ts";
import { PeFile } from "./peFile.ts";
import { readDebugFile, readLoadConfig, readPointers, readThreads } from "./tables.ts";

const X86_64 = 0x8664;
const MACHINES: Record<number, string> = { 0x14c: "32-bit x86", 0x1c4: "32-bit ARM", 0xaa64: "ARM64" };
/** Programs, drivers and firmware for UEFI, which does not have the functions of Windows. */
const UEFI = [10, 11, 12, 13];

export const isPe = (bytes: Uint8Array) => startOfHeader(bytes) !== null;

export function loadPe(bytes: Uint8Array): LoadResult {
  const header = readWhole(bytes);
  if (!header) return unsupported("the PE header is not complete");
  if (header.machine !== X86_64) return unsupported(`the file is for ${MACHINES[header.machine] ?? `the processor 0x${header.machine.toString(16)}`}, and gander only reads x86-64`);
  if (!header.isWide) return unsupported("the PE header is not the one of a 64-bit file");
  const file = new PeFile(bytes, header);
  const { reachedByPointers, hasArm } = readLoadConfig(file);
  if (hasArm) return unsupported("the file also has code for ARM64 (ARM64EC or ARM64X), and gander only reads x86-64");
  if (header.directory(DirectoryIndex.dotnet).size > 0) file.diagnostics.push({ part: "file", problem: "it is a program for .NET, and gander does not read that code. It only shows the code for the processor" });

  const { imports, libraries } = readImports(file);
  const { ownName, symbols, forwarders, numbered } = readExports(file);
  const { buildId, path: debugFile } = readDebugFile(file);
  const { pieces, guardedCode } = new CodeRules(file);
  const { callbacks, threadData } = readThreads(file);
  const pointers = readPointers(file);
  const entry = header.entry === null ? null : file.addressOf(header.entry);
  const functionHints: FunctionHint[] = [
    ...(entry === null ? [] : [{ address: entry, origin: "entry" } as const]),
    ...symbols.filter(({ kind }) => kind === "function").map(({ address }) => ({ address, origin: "symbol" }) as const),
    ...reachedByPointers.map((address) => ({ address, origin: "pointerCheck" }) as const),
    ...callbacks.map((address) => ({ address, origin: "initializer" }) as const),
    ...pieces.map(({ start }) => ({ address: start, origin: "unwindTable" }) as const),
  ];
  const mappings = describeMappings(file);
  file.claims.push({ offset: 0n, size: BigInt(header.headersSize), level: "decoded", what: "headers" });
  for (const { name, offset, fileSize } of header.sections) file.claims.push({ offset: BigInt(offset), size: BigInt(fileSize), level: "section", what: name });

  return { kind: "loaded", bytes, image: {
    platform: { processor: "x86-64", system: UEFI.includes(header.subsystem) ? null : "windows", convention: "windows" }, type: header.isLibrary ? "shared" : "executable", ownName, libraries, buildId, entry, mappings,
    fixedAddress: !header.isMovable,
    sections: header.sections.map((section) => describeSection(file, section)),
    symbols: withSourceNames(symbols), imports: withSourceNames(imports).map((entry) => ({ ...entry, sourceName: (entry.from.kind === "library" ? nameInLibrary(entry.from.library, entry.name) : undefined) ?? entry.sourceName })), functionHints, codeExtents: pieces.map(({ start, size }) => ({ start, size })),
    pointers, constructors: callbacks,
    sealed: [], variableSlots: [], conventions: new Map(), guardedCode, handlerSlots: [], choices: [], copies: [], threadData: null, threadSlots: [], debugSections: [],
    details: { format: "pe", pe: { threadData, forwarders, numbered, debugFile } },
    coverage: computeCoverage(bytes, file.claims),
    diagnostics: file.diagnostics,
  } };
}

/** The rules of a file that `loadPe` could read. */
export const readCodeRules = (bytes: Uint8Array): UnwindInfo => new CodeRules(new PeFile(bytes, readWhole(bytes)!));

const unsupported = (reason: string): LoadResult => ({ kind: "unsupported", reason });

function readWhole(bytes: Uint8Array): PeHeader | null {
  try {
    return readHeader(bytes, startOfHeader(bytes)!);
  } catch (error) {
    if (!(error instanceof BadData)) throw error;
    return null;
  }
}

/** The headers are in memory too, before the sections. */
function describeMappings(file: PeFile): Mapping[] {
  const { headersSize, sections } = file.header;
  const headers: PeSection = { name: "", rva: 0, size: headersSize, offset: 0, fileSize: headersSize, flags: SectionFlag.read };
  return [headers, ...sections].filter(({ size }) => size > 0).map(({ rva, size, offset, fileSize, flags }) => ({
    address: file.addressOf(rva), size: BigInt(size), source: fileSize > 0 ? { offset: fileOffset(BigInt(offset)), size: BigInt(fileSize) } : null,
    permissions: { read: (flags & SectionFlag.read) !== 0, write: (flags & SectionFlag.write) !== 0, execute: (flags & SectionFlag.execute) !== 0 },
  }));
}

const describeSection = (file: PeFile, { name, rva, size, offset, fileSize, flags }: PeSection): Section =>
  ({ name, size: BigInt(size), address: file.addressOf(rva), offset: fileSize > 0 ? fileOffset(BigInt(offset)) : null, hasCode: (flags & SectionFlag.code) !== 0 });
