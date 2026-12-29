import { type Address, address } from "../../shared/index.ts";
import type { CodeExtent, GuardedCode } from "../image/codeExtent.ts";
import type { Mapping } from "../image/mapping.ts";
import { BadData } from "../badData.ts";
import type { Cursor } from "./cursor.ts";
import type { ElfFile } from "./elfFile.ts";
import { cursorAt, readUnwindRecord, type SharedRecord } from "./unwindRecord.ts";
import type { UnwindEntry } from "./unwindTable.ts";

export interface UnwindRecords {
  /** Where each piece of code starts. */
  starts: Address[];
  extents: CodeExtent[];
  guardedCode: GuardedCode[];
  handlerSlots: Address[];
}

/** Reads the records in .eh_frame that the table points to. */
export function readUnwindRecords(file: ElfFile, mappings: readonly Mapping[], entries: readonly UnwindEntry[]): UnwindRecords {
  const shared = new Map<number, SharedRecord>();
  const starts: Address[] = [];
  const extents: CodeExtent[] = [];
  const guardedCode: GuardedCode[] = [];
  let failed = 0;
  for (const { start: first, record } of entries) {
    let start = first;
    try {
      const { size, exceptionTable: table, shared: { isSignalReturn } } = readUnwindRecord(file, mappings, record, shared);
      // libc starts this record one byte before the code, because who reads the stack looks before each return address.
      const before = isSignalReturn ? 1n : 0n;
      start = address(first + before);
      extents.push({ start, size: size - before });
      if (table !== null) for (const guarded of readGuarded(cursorAt(file, mappings, table), start)) guardedCode.push(guarded);
    } catch (error) {
      if (!(error instanceof BadData)) throw error;
      failed++;
    }
    starts.push(start);
  }
  if (failed > 0) file.report("unwind records", `${failed} of ${entries.length} records cannot be read`);
  const handlerSlots = new Set([...shared.values()].flatMap(({ handlerSlot }) => handlerSlot ?? []));
  return { starts, extents, guardedCode, handlerSlots: [...handlerSlots] };
}

/** Reads the calls that can throw, and where each one continues. Most languages use this format. */
function readGuarded(cursor: Cursor, start: Address): GuardedCode[] {
  const base = cursor.pointer(cursor.u8()) ?? start;
  if (cursor.u8() !== 0xff) cursor.uleb(); // where the types of the exceptions are
  const encoding = cursor.u8() & 0x0f;
  const size = Number(cursor.uleb());
  const end = cursor.offset + size;
  const found: GuardedCode[] = [];
  while (cursor.offset < end) {
    const from = cursor.value(encoding);
    const size = cursor.value(encoding);
    const pad = cursor.value(encoding);
    cursor.uleb(); // what to do with the exception
    if (pad !== 0n) found.push({ start: address(BigInt.asUintN(64, start + from)), size, landingPad: address(BigInt.asUintN(64, base + pad)) });
  }
  return found;
}
