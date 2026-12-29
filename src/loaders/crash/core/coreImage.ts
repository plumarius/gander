import { address } from "../../../shared/index.ts";
import { computeCoverage } from "../../coverage/coverage.ts";
import { ElfFile } from "../../elf/elfFile.ts";
import { readHeader } from "../../elf/header.ts";
import { readMappings, readSegments, SegmentType } from "../../elf/segments.ts";
import { LINUX } from "../../image/platform.ts";
import type { Section } from "../../image/section.ts";
import type { LoadResult } from "../../loadImage.ts";
import { CoreDump } from "./coreDump.ts";

const STACK_POINTER = 7;
/** Pointers after the first 4 GB of the memory are not found. */
const MAX_SIZE = 2n ** 32n;

/**
 * The memory of a process that crashed, as an image that nothing loads: its strings, bytes and pointers. It only has what the dump has.
 * Linux leaves out what is the same in a file, such as the code, and that is not zeros.
 */
export function loadCore(bytes: Uint8Array): LoadResult {
  const core = CoreDump.read(bytes);
  if ("problem" in core) return { kind: "unsupported", reason: core.problem };
  const file = new ElfFile(bytes);
  const segments = readSegments(file, readHeader(file)!);
  for (const { type, offset, fileSize } of segments) if (type === SegmentType.note) file.claims.push({ ...file.clip(offset, fileSize), level: "decoded", what: "notes" });
  const mappings = readMappings(file, segments.map((segment) => ({ ...segment, memorySize: segment.fileSize })));

  const size = mappings.reduce((sum, mapping) => sum + mapping.size, 0n);
  if (size > MAX_SIZE) file.report("memory", `it has 0x${size.toString(16)} bytes, and only the pointers in the first 4 GB of it, and to them, are found`);

  // A file has one range with all its parts, so a distance from its start is an address in a library.
  const files = core.modules.map(({ path, start, end }) => ({ name: path, start, end }));
  const stacks = core.threads.flatMap(({ id, registers }) => {
    const region = core.regions.find(({ start, end }) => registers[STACK_POINTER]! >= start && registers[STACK_POINTER]! < end);
    return region ? [{ name: `[stack of thread ${id}]`, start: region.start, end: region.end }] : [];
  });
  const sections = [...files, ...stacks].map(({ name, start, end }): Section => ({ name, address: address(start), size: end - start, offset: null, hasCode: false }));
  return { kind: "loaded", bytes, image: {
    platform: LINUX, type: "core", ownName: null, libraries: [], buildId: null, entry: null, mappings, sections,
    fixedAddress: true, // all the pointers have the address of what they point to
    symbols: [], imports: [], functionHints: [], codeExtents: [], guardedCode: [], handlerSlots: [], conventions: new Map(), pointers: [], choices: [], sealed: [], variableSlots: [], constructors: [], copies: [],
    threadData: null, threadSlots: [], debugSections: [],
    details: { format: "elf", elf: { interpreter: null, relocations: [], relocationSymbols: [], otherSymbols: [] } },
    coverage: computeCoverage(bytes, file.claims),
    diagnostics: file.diagnostics,
  } };
}
