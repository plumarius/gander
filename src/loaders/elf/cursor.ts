import { BadData } from "../badData.ts";
import type { ElfFile } from "./elfFile.ts";

/** The encodings of pointers in unwind data. The high bits say what the value is relative to. */
const OMITTED = 0xff;
const RELATIVE_TO_ITSELF = 0x10;

/** Reads values one after the other. It throws `BadData`, which the reader of each record catches. */
export class Cursor {
  private readonly view: DataView;

  constructor(private readonly file: ElfFile, public offset: number, private readonly toAddress: bigint) {
    this.view = new DataView(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength);
  }

  /** The address in memory of the next value. */
  get address(): bigint {
    return this.toAddress + BigInt(this.offset);
  }

  u8(): number { return this.view.getUint8(this.take(1)); }
  u32(): number { return this.view.getUint32(this.take(4), true); }

  uleb(): bigint {
    let value = 0n;
    for (let shift = 0n; shift < 64n; shift += 7n) {
      const byte = this.u8();
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
    throw new BadData();
  }

  sleb(): bigint {
    let value = 0n;
    for (let shift = 0n; shift < 64n; shift += 7n) {
      const byte = this.u8();
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return BigInt.asIntN(Number(shift) + 7, value);
    }
    throw new BadData();
  }

  bytes(size: number): Uint8Array {
    const at = this.take(size);
    return this.file.bytes.subarray(at, at + size);
  }

  text(): string {
    const start = this.offset;
    while (this.u8() !== 0);
    return new TextDecoder().decode(this.file.bytes.subarray(start, this.offset - 1));
  }

  skip(size: number): void { this.take(size); }

  /** null: there is no pointer. */
  pointer(encoding: number): bigint | null {
    if (encoding === OMITTED) return null;
    const at = this.address;
    const value = this.value(encoding & 0x0f);
    if (value === 0n) return null;
    switch (encoding & 0xf0) {
      case 0: return value;
      case RELATIVE_TO_ITSELF: return BigInt.asUintN(64, at + value);
      default: throw new BadData();
    }
  }

  /** A number in one of the encodings of a pointer, without what it is relative to. */
  value(format: number): bigint {
    switch (format) {
      case 0x0: case 0x4: return this.view.getBigUint64(this.take(8), true);
      case 0x1: return this.uleb();
      case 0x2: return BigInt(this.view.getUint16(this.take(2), true));
      case 0x3: return BigInt(this.u32());
      case 0xa: return BigInt(this.view.getInt16(this.take(2), true));
      case 0xb: return BigInt(this.view.getInt32(this.take(4), true));
      case 0xc: return this.view.getBigInt64(this.take(8), true);
      default: throw new BadData();
    }
  }

  private take(size: number): number {
    const at = this.offset;
    if (at + size > this.view.byteLength) throw new BadData();
    this.offset += size;
    return at;
  }
}
