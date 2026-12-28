import { BadData } from "../badData.ts";

export interface PeSection {
  name: string;
  rva: number;
  size: number;
  offset: number;
  /** The bytes that the file has. In memory, zeros follow them. */
  fileSize: number;
  flags: number;
}

/** A table that the header names. The size is 0 when the file does not have it. */
export interface Directory { rva: number; size: number }

export const DirectoryIndex = { exports: 0, imports: 1, exceptions: 3, relocations: 5, debug: 6, threads: 9, loadConfig: 10, delayedImports: 13, dotnet: 14 } as const;

export const SectionFlag = { code: 0x20, execute: 0x20000000, read: 0x40000000, write: 0x80000000 } as const;

export interface PeHeader {
  machine: number;
  /** It is a file of 64 bits. In one of 32, the rest of the header is at other places, and what is here is wrong. */
  isWide: boolean;
  isLibrary: boolean;
  subsystem: number;
  /** The system can put it at another address. The firmware does it with any file for UEFI, also without the flag that says so. */
  isMovable: boolean;
  base: bigint;
  /** In memory. */
  size: number;
  headersSize: number;
  /** null: it has none, as a library with only resources. */
  entry: number | null;
  sections: PeSection[];
  directory(index: number): Directory;
}

const WITHOUT_RELOCATIONS = 1;
const LIBRARY = 0x2000;
const MOVABLE = 0x40;
const WIDE = 0x20b;
const SECTION_SIZE = 40;
const SYMBOL_SIZE = 18;

/** Where the header of the file starts, after the one for DOS. null: it is not a PE file. */
export function startOfHeader(bytes: Uint8Array): number | null {
  if (bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return null;
  const start = new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(0x3c, true);
  return Buffer.from(bytes.subarray(start, start + 4)).toString("latin1") === "PE\0\0" ? start : null;
}

/** Throws `BadData` when the header is not complete. */
export function readHeader(bytes: Uint8Array, start: number): PeHeader {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const inside = (at: number, size: number) => {
    if (at + size > bytes.length) throw new BadData();
    return at;
  };
  const u16 = (at: number) => view.getUint16(inside(at, 2), true);
  const u32 = (at: number) => view.getUint32(inside(at, 4), true);
  const optional = start + 24;
  const machine = u16(start + 4);
  const isWide = u16(optional) === WIDE;
  const flags = u16(start + 22);
  const directories = optional + 112;
  const count = u32(directories - 4);
  // GNU ld gives a number in a table of strings to a name of more than 8 letters.
  const names = u32(start + 12) + u32(start + 16) * SYMBOL_SIZE;
  const table = optional + u16(start + 20);
  const sections = Array.from({ length: u16(start + 6) }, (_, i): PeSection => {
    const at = table + i * SECTION_SIZE;
    const name = textAt(bytes, at, at + 8);
    const size = u32(at + 8);
    const stored = u32(at + 16);
    const offset = u32(at + 20);
    const place = /^\/\d+$/.test(name) ? names + Number(name.slice(1)) : null;
    return {
      name: place === null ? name : textAt(bytes, place, bytes.length), rva: u32(at + 12), size: size || stored, offset,
      fileSize: Math.max(0, Math.min(stored, size || stored, bytes.length - offset)), flags: u32(at + 36),
    };
  });
  const directory = (index: number) => (index < count && directories + index * 8 + 8 <= table ? { rva: u32(directories + index * 8), size: u32(directories + index * 8 + 4) } : { rva: 0, size: 0 });
  return {
    machine, isWide, sections, isLibrary: (flags & LIBRARY) !== 0, subsystem: u16(optional + 68), isMovable: (flags & WITHOUT_RELOCATIONS) === 0 && ((u16(optional + 70) & MOVABLE) !== 0 || directory(DirectoryIndex.relocations).size > 0),
    base: view.getBigUint64(inside(optional + 24, 8), true), size: u32(optional + 56), headersSize: Math.min(u32(optional + 60), bytes.length), entry: u32(optional + 16) || null, directory,
  };
}

function textAt(bytes: Uint8Array, start: number, limit: number): string {
  const end = bytes.subarray(start, limit).indexOf(0);
  return new TextDecoder().decode(bytes.subarray(start, end < 0 ? limit : start + end));
}
