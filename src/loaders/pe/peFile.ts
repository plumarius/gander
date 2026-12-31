import { type Address, address, type Diagnostic } from "../../shared/index.ts";
import { BadData } from "../badData.ts";
import { Cursor } from "../cursor.ts";
import type { CoverageClaim } from "../coverage/coverage.ts";
import type { PeHeader, PeSection } from "./header.ts";

/**
 * A PE file as Windows puts it in memory. An RVA counts from the start of the image there, and all the tables use it.
 * The readers throw `BadData` outside the file, and `part` catches it.
 */
export class PeFile {
  readonly diagnostics: Diagnostic[] = [];
  readonly claims: CoverageClaim[] = [];
  private readonly view: DataView;

  constructor(readonly bytes: Uint8Array, readonly header: PeHeader) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  u8(rva: number): number { return this.view.getUint8(this.offsetOf(rva, 1)); }
  u16(rva: number): number { return this.view.getUint16(this.offsetOf(rva, 2), true); }
  u32(rva: number): number { return this.view.getUint32(this.offsetOf(rva, 4), true); }
  u64(rva: number): bigint { return this.view.getBigUint64(this.offsetOf(rva, 8), true); }

  text(rva: number): string {
    const start = this.offsetOf(rva, 1);
    const end = this.bytes.indexOf(0, start);
    if (end < 0) throw new BadData();
    return new TextDecoder().decode(this.bytes.subarray(start, end));
  }

  addressOf(rva: number): Address {
    return address(BigInt.asUintN(64, this.header.base + BigInt(rva)));
  }

  cursorAt(rva: number): Cursor {
    const offset = this.offsetOf(rva, 1);
    return new Cursor(this, offset, this.addressOf(rva) - BigInt(offset));
  }

  /** From an address, as some tables have it. null: it is not in the image. */
  rvaOf(at: bigint): number | null {
    const rva = at - this.header.base;
    return rva >= 0n && rva < BigInt(this.header.size) ? Number(rva) : null;
  }

  sectionAt(rva: number): PeSection | undefined {
    return this.header.sections.find((section) => rva >= section.rva && rva < section.rva + section.size);
  }

  /** Reads one part of the file. When it is damaged, the rest of the file is still good, and so is what `read` already kept. */
  part(name: string, read: () => void): void {
    try {
      read();
    } catch (error) {
      if (!(error instanceof BadData)) throw error;
      this.diagnostics.push({ part: name, problem: "it is damaged, and gander only has what was before the damage" });
    }
  }

  claim(rva: number, size: number, what: string): void {
    this.claims.push({ offset: BigInt(this.offsetOf(rva, size)), size: BigInt(size), level: "decoded", what });
  }

  private offsetOf(rva: number, size: number): number {
    const { sections, headersSize } = this.header;
    const section = sections.find((each) => rva >= each.rva && rva + size <= each.rva + each.fileSize);
    const offset = section ? section.offset + rva - section.rva : rva + size <= headersSize ? rva : -1;
    if (offset < 0) throw new BadData();
    return offset;
  }
}
