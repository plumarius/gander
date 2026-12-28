import { type Address, address } from "../../shared/index.ts";
import type { Mapping } from "../image/mapping.ts";
import { BadData } from "../badData.ts";
import type { ElfFile } from "./elfFile.ts";
import { type ElfSection, SectionType } from "./sections.ts";
import { type Segment, SegmentType } from "./segments.ts";
import { walkUnwindRecords, readUnwindRecord } from "./unwindRecord.ts";

const WHAT = "unwind table";
/** Version 1, with the encodings that GNU ld and lld write. */
const EXPECTED = 0x3b03_1b01;
/** Zig writes an index without a table. It only says where .eh_frame is. */
const WITHOUT_TABLE = 0xffff_1b01;

export interface UnwindEntry {
  start: Address;
  /** Where the full record of this code is, in .eh_frame. */
  record: Address;
}

/** Where each piece of code starts, from the index in .eh_frame_hdr. A program without symbols still has it. Old systems have no index. */
export function readUnwindTable(file: ElfFile, segments: readonly Segment[], mappings: readonly Mapping[], sections: readonly ElfSection[]): UnwindEntry[] {
  const segment = segments.find(({ type }) => type === SegmentType.unwindTable);
  if (!segment) {
    const records = sections.find(({ name, type }) => name === ".eh_frame" && type !== SectionType.noBytes);
    return records ? readWithoutTable(file, mappings, address(records.address), records.address + records.size) : [];
  }
  const header = file.entry(WHAT, segment.offset, 8, (view, at) => ({ format: view.getUint32(at, true), records: view.getInt32(at + 4, true) }));
  if (!header) return [];
  if (header.format === WITHOUT_TABLE) return readWithoutTable(file, mappings, address(segment.address + 4n + BigInt(header.records)), null);
  if (header.format !== EXPECTED) {
    file.report(WHAT, `the format 0x${header.format.toString(16)} is not supported`);
    return [];
  }
  const count = file.entry(WHAT, segment.offset + 8n, 4, (view, at) => BigInt(view.getUint32(at, true)));
  if (count === null) return [];
  const relative = (value: number) => address(BigInt.asUintN(64, segment.address + BigInt(value)));
  return file.table({ what: WHAT, offset: segment.offset + 12n, count, entrySize: 8 }, (view, at) => ({
    start: relative(view.getInt32(at, true)),
    record: relative(view.getInt32(at + 4, true)),
  }));
}

function readWithoutTable(file: ElfFile, mappings: readonly Mapping[], first: Address, end: bigint | null): UnwindEntry[] {
  const known = new Map();
  const entries: UnwindEntry[] = [];
  try {
    for (const record of walkUnwindRecords(file, mappings, first, end)) entries.push({ start: readUnwindRecord(file, mappings, record, known).start, record });
  } catch (error) {
    if (!(error instanceof BadData)) throw error;
    file.report(WHAT, `the records after the first ${entries.length} cannot be read`);
  }
  return entries.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}
