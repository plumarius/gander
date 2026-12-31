import { address } from "../../shared/index.ts";
import { findInFile, type Mapping } from "../image/mapping.ts";
import { BadData } from "../badData.ts";
import { Cursor } from "../cursor.ts";
import { type ElfRelocation, RELATIVE } from "./details.ts";
import type { ElfFile } from "./elfFile.ts";

const POINTER = 8;

/** A real file has the 8 bytes of each pointer, so more pointers than that come from a damaged file. */
const mostPointers = (file: ElfFile) => file.bytes.length / POINTER;

/**
 * Reads the format of `DT_RELR`, which only has pointers to the same image. An even number is the place of a
 * pointer. An odd one is a bitmap that says which of the next 63 places are pointers too. The value is in the place.
 */
export function readRelr(file: ElfFile, mappings: readonly Mapping[], offset: bigint, size: bigint): ElfRelocation[] {
  const what = "packed relocations";
  const found: ElfRelocation[] = [];
  let missing = 0;
  const add = (at: bigint) => {
    const place = findInFile(mappings, address(at));
    if (place && place.available >= POINTER) found.push({ address: address(at), type: RELATIVE, symbol: 0, addend: file.signed64(place.offset) });
    else missing++;
  };
  let next = 0n;
  for (const entry of file.table({ what, offset, count: size / 8n, entrySize: 8 }, (view, at) => view.getBigUint64(at, true))) {
    if (found.length + missing > mostPointers(file)) {
      file.report(what, "there are more pointers than the file can hold");
      break;
    }
    if ((entry & 1n) === 0n) {
      add(entry);
      next = entry + 8n;
    } else {
      for (let bits = entry >> 1n, at = next; bits !== 0n; bits >>= 1n, at += 8n) if (bits & 1n) add(at);
      next += 63n * 8n;
    }
  }
  if (missing > 0) file.report(what, `${missing} pointers are at an address that has no bytes in the file`);
  return found;
}

const Group = { sameInfo: 1n, sameDistance: 2n, sameAddend: 4n, hasAddend: 8n } as const;

/** Reads the format of `DT_ANDROID_RELA`: groups of relocations, where each number is the change from the one before. */
export function readAndroidRelocations(file: ElfFile, offset: bigint, size: bigint): ElfRelocation[] {
  const what = "packed relocations of Android";
  const table = file.clip(offset, size);
  file.claims.push({ ...table, level: "decoded", what });
  const cursor = new Cursor(file, Number(table.offset), 0n);
  const end = Number(table.offset + table.size);
  const found: ElfRelocation[] = [];
  try {
    if (cursor.u32() !== 0x32535041) throw new BadData(); // APS2
    const count = cursor.sleb();
    let at = cursor.sleb();
    let addend = 0n;
    while (found.length < count) {
      let left = cursor.sleb();
      const flags = cursor.sleb();
      const distance = flags & Group.sameDistance ? cursor.sleb() : null;
      const sharedInfo = flags & Group.sameInfo ? cursor.sleb() : null;
      if ((flags & Group.hasAddend) === 0n) addend = 0n;
      else if (flags & Group.sameAddend) addend += cursor.sleb();
      if (left <= 0n) throw new BadData();
      for (; left > 0n; left--) {
        at += distance ?? cursor.sleb();
        const info = sharedInfo ?? cursor.sleb();
        if ((flags & (Group.hasAddend | Group.sameAddend)) === Group.hasAddend) addend += cursor.sleb();
        if (cursor.offset > end || found.length > mostPointers(file)) throw new BadData();
        found.push({ address: address(BigInt.asUintN(64, at)), type: Number(info & 0xffffffffn), symbol: Number(BigInt.asUintN(32, info >> 32n)), addend });
      }
    }
  } catch (error) {
    if (!(error instanceof BadData)) throw error;
    file.report(what, `the table is damaged after ${found.length} relocations`);
  }
  return found;
}
