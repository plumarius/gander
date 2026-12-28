import { buildIdOf } from "./buildId.ts";
import { type Address, address } from "../../shared/index.ts";
import type { Pointer } from "../image/pointer.ts";
import type { PeThreadData } from "./details.ts";
import { DirectoryIndex } from "./header.ts";
import type { PeFile } from "./peFile.ts";

const WORD = 8;
/** The kinds of relocations: only to fill the block, and an address of 8 bytes. The others are of 32 bits and other processors. */
const NOTHING = 0, ADDRESS = 10;
const CODE_VIEW = 2;
/** "RSDS" */
const PDB = 0x53445352;

/** The addresses that Windows changes when it puts the image at another place. */
export function readPointers(file: PeFile): Pointer[] {
  const pointers: Pointer[] = [];
  const { rva: start, size } = file.header.directory(DirectoryIndex.relocations);
  if (start > 0) file.part("relocations", () => {
    const others = new Set<number>();
    for (let block = start; block < start + size;) {
      const page = file.u32(block);
      const end = block + file.u32(block + 4);
      if (end < block + 8) break; // zeros after the last block
      for (let at = block + 8; at < end; at += 2) {
        const entry = file.u16(at);
        const kind = entry >> 12;
        const place = page + (entry & 0xfff);
        const to = kind === ADDRESS ? file.u64(place) : null;
        if (to !== null && file.rvaOf(to) !== null) pointers.push({ at: file.addressOf(place), to: address(to), slot: false });
        else if (kind !== NOTHING && kind !== ADDRESS) others.add(kind);
      }
      block = end;
    }
    if (others.size > 0) file.diagnostics.push({ part: "relocations", problem: `gander does not know the kinds ${[...others].join(", ")}` });
    file.claim(start, size, "relocations");
  });
  return pointers;
}

export interface LoadConfig {
  /** The functions that a pointer can reach. The code checks it before a call (Control Flow Guard). */
  reachedByPointers: Address[];
  /** It also has code for ARM64 (ARM64EC and ARM64X). */
  hasArm: boolean;
}

export function readLoadConfig(file: PeFile): LoadConfig {
  const found: LoadConfig = { reachedByPointers: [], hasArm: false };
  const { rva: start } = file.header.directory(DirectoryIndex.loadConfig);
  if (start > 0) file.part("load configuration", () => {
    const size = file.u32(start); // each version of Windows adds fields at the end
    const wide = (offset: number) => (size >= offset + WORD ? file.u64(start + offset) : 0n);
    found.hasArm = wide(200) !== 0n;
    const table = file.rvaOf(wide(128));
    const count = Number(wide(136));
    const entrySize = 4 + (size >= 148 ? file.u32(start + 144) >>> 28 : 0);
    for (let i = 0; table !== null && i < count; i++) found.reachedByPointers.push(file.addressOf(file.u32(table + i * entrySize)));
    if (table !== null && count > 0) file.claim(table, count * entrySize, "functions that pointers can reach");
    file.claim(start, size, "load configuration");
  });
  return found;
}

/** The variables of each thread. `callbacks`: the functions that run when a thread starts or ends, and before the entry. */
export function readThreads(file: PeFile): { callbacks: Address[]; threadData: PeThreadData | null } {
  const found: ReturnType<typeof readThreads> = { callbacks: [], threadData: null };
  const { rva: start } = file.header.directory(DirectoryIndex.threads);
  if (start > 0) file.part("thread variables", () => {
    const [first, end, index] = [file.u64(start), file.u64(start + 8), file.u64(start + 16)];
    if (file.rvaOf(first) !== null && file.rvaOf(index) !== null && end >= first) found.threadData = { start: address(first), size: Number(end - first), zeros: file.u32(start + 32), index: address(index) };
    const list = file.rvaOf(file.u64(start + 24));
    for (let at = list; at !== null; at += WORD) {
      const to = file.u64(at);
      if (to === 0n) break;
      if (file.rvaOf(to) !== null) found.callbacks.push(address(to));
    }
    file.claim(start, 40, "thread variables");
  });
  return found;
}

/** What says which PDB is the one of this build. `buildId`: as the servers of symbols write it, with the GUID and then the age. */
export function readDebugFile(file: PeFile): { buildId: string | null; path: string | null } {
  const found: ReturnType<typeof readDebugFile> = { buildId: null, path: null };
  const { rva: start, size } = file.header.directory(DirectoryIndex.debug);
  if (start > 0) file.part("debug directory", () => {
    for (let at = start; at + 28 <= start + size && found.buildId === null; at += 28) {
      const data = file.u32(at + 20);
      if (file.u32(at + 12) !== CODE_VIEW || file.u32(data) !== PDB) continue;
      found.path = file.text(data + 24);
      found.buildId = buildIdOf(Uint8Array.from({ length: 20 }, (_, i) => file.u8(data + 4 + i)));
      file.claim(data, file.u32(at + 16), "name of the PDB");
    }
    file.claim(start, size, "debug directory");
  });
  return found;
}
