import { type Address, address } from "../../shared/index.ts";
import { findInFile, type Mapping } from "../image/mapping.ts";
import { BadData } from "../badData.ts";
import { Cursor } from "../cursor.ts";
import type { ElfFile } from "./elfFile.ts";

/** In the encoding of a pointer: the value is where the pointer is. */
const INDIRECT = 0x80;
/** 4 bytes with the distance from themselves, as gcc and clang write it. */
const INDIRECT_FROM_HERE = 0x9b;

/** The instructions that say where the registers of the caller are, as a part of the file. */
export interface Instructions { start: number; end: number }

/** What the records of one compiler unit share (a CIE). */
export interface SharedRecord {
  codeEncoding: number;
  exceptionEncoding: number;
  /** The code where a signal handler returns. */
  isSignalReturn: boolean;
  /** Where the address of the function that handles exceptions is. null: there is none, or the record has the address itself. */
  handlerSlot: Address | null;
  codeAlignment: bigint;
  dataAlignment: bigint;
  returnRegister: number;
  instructions: Instructions;
}

/** The record of one piece of code (an FDE). */
export interface UnwindRecord { start: Address; size: bigint; exceptionTable: bigint | null; shared: SharedRecord; instructions: Instructions }

export function cursorAt(file: ElfFile, mappings: readonly Mapping[], at: bigint): Cursor {
  const found = findInFile(mappings, address(at));
  if (!found) throw new BadData();
  return new Cursor(file, Number(found.offset), at - found.offset);
}

/** `known`: the shared records that were read already, by their offset. */
export function readUnwindRecord(file: ElfFile, mappings: readonly Mapping[], record: Address, known: Map<number, SharedRecord>): UnwindRecord {
  const cursor = cursorAt(file, mappings, record);
  const length = cursor.u32();
  // A length of 0xffffffff means that 64 bits follow. No linker in use writes that.
  if (length === 0xffffffff) throw new BadData();
  const sharedOffset = cursor.offset;
  const end = sharedOffset + length;
  const sharedAt = sharedOffset - cursor.u32();
  if (sharedAt < 0) throw new BadData();
  let shared = known.get(sharedAt);
  if (!shared) known.set(sharedAt, shared = readShared(new Cursor(file, sharedAt, cursor.address - BigInt(cursor.offset))));
  const code = address(cursor.pointer(shared.codeEncoding) ?? 0n);
  const size = cursor.value(shared.codeEncoding & 0x0f);
  const start = Number(cursor.uleb()) + cursor.offset; // after the next part
  return { start: code, size, exceptionTable: cursor.pointer(shared.exceptionEncoding), shared, instructions: { start, end } };
}

/** Goes through the records one after the other, for a file whose index does not have them. The last one has no bytes, or ends at `end`. */
export function* walkUnwindRecords(file: ElfFile, mappings: readonly Mapping[], first: Address, end: bigint | null): Generator<Address> {
  for (let at = first; end === null || at < end;) {
    const cursor = cursorAt(file, mappings, at);
    const length = cursor.u32();
    if (length === 0) return;
    if (cursor.u32() !== 0) yield at; // 0 is a shared record
    at = address(at + 4n + BigInt(length));
  }
}

function readHandlerSlot(cursor: Cursor): Address | null {
  const encoding = cursor.u8();
  if (encoding !== INDIRECT_FROM_HERE) {
    cursor.value(encoding & 0x0f);
    return null;
  }
  const slot = cursor.pointer(encoding & ~INDIRECT);
  return slot === null ? null : address(slot);
}

function readShared(cursor: Cursor): SharedRecord {
  const end = cursor.u32() + cursor.offset;
  cursor.skip(4); // an ID that is 0
  cursor.skip(1); // version
  const features = cursor.text();
  const shared = {
    codeEncoding: 0, exceptionEncoding: 0xff, isSignalReturn: false, handlerSlot: null as Address | null,
    codeAlignment: cursor.uleb(), dataAlignment: cursor.sleb(), returnRegister: Number(cursor.uleb()),
    instructions: { start: cursor.offset, end },
  };
  if (!features.startsWith("z")) return shared;
  shared.instructions.start = Number(cursor.uleb()) + cursor.offset; // after the next part
  for (const feature of features.slice(1)) {
    if (feature === "R") shared.codeEncoding = cursor.u8();
    else if (feature === "L") shared.exceptionEncoding = cursor.u8();
    else if (feature === "P") shared.handlerSlot = readHandlerSlot(cursor);
    else if (feature === "S") shared.isSignalReturn = true;
    else throw new BadData();
  }
  return shared;
}
