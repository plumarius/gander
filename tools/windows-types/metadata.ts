/** Reads the tables of a .winmd file, which is a library of .NET without code (ECMA-335, partition II). */

type Row = readonly number[];
/** How each column is written: a number of bytes, a heap, a table, or one of several tables. */
type Column = 2 | 4 | "string" | "guid" | "blob" | { table: number } | { tag: number; tables: readonly number[] };

export const TABLE = { typeRef: 1, typeDef: 2, field: 4, method: 6, param: 8, interfaceImpl: 9, memberRef: 10, constant: 11, attribute: 12, classLayout: 15, fieldLayout: 16, moduleRef: 26, typeSpec: 27, implMap: 28, nestedClass: 41 } as const;

const to = (table: number): Column => ({ table });
const oneOf = (tag: number, ...tables: number[]): Column => ({ tag, tables });
const TYPE_DEF_OR_REF = oneOf(2, 2, 1, 27);
const ATTRIBUTE_OWNERS = [6, 4, 1, 2, 8, 9, 10, 0, 14, 23, 20, 17, 26, 27, 32, 35, 38, 39, 40, 42, 44, 43];
const IMPLEMENTATION = oneOf(2, 38, 35, 39);

const COLUMNS: Record<number, readonly Column[]> = {
  0: [2, "string", "guid", "guid", "guid"], 1: [oneOf(2, 0, 26, 35, 1), "string", "string"], 2: [4, "string", "string", TYPE_DEF_OR_REF, to(4), to(6)],
  4: [2, "string", "blob"], 6: [4, 2, 2, "string", "blob", to(8)], 8: [2, 2, "string"], 9: [to(2), TYPE_DEF_OR_REF],
  10: [oneOf(3, 2, 1, 26, 6, 27), "string", "blob"], 11: [2, oneOf(2, 4, 8, 23), "blob"], 12: [oneOf(5, ...ATTRIBUTE_OWNERS), oneOf(3, 99, 99, 6, 10, 99), "blob"],
  13: [oneOf(1, 4, 8), "blob"], 14: [2, oneOf(2, 2, 6, 32), "blob"], 15: [2, 4, to(2)], 16: [4, to(4)], 17: ["blob"], 18: [to(2), to(20)], 20: [2, "string", TYPE_DEF_OR_REF],
  21: [to(2), to(23)], 23: [2, "string", "blob"], 24: [2, to(6), oneOf(1, 20, 23)], 25: [to(2), oneOf(1, 6, 10), oneOf(1, 6, 10)], 26: ["string"], 27: ["blob"],
  28: [2, oneOf(1, 4, 6), "string", to(26)], 29: [4, to(4)], 32: [4, 2, 2, 2, 2, 4, "blob", "string", "string"], 35: [2, 2, 2, 2, 4, "blob", "string", "string", "blob"],
  38: [4, "string", "blob"], 39: [4, 4, "string", "string", IMPLEMENTATION], 40: [4, 4, "string", IMPLEMENTATION], 41: [to(2), to(2)], 42: [2, 2, oneOf(1, 2, 6), "string"], 43: [oneOf(1, 6, 10), "blob"], 44: [to(42), TYPE_DEF_OR_REF],
};

export interface Reference { table: number; row: number }

export class Metadata {
  private readonly rows = new Map<number, Row[]>();
  private readonly heaps = new Map<string, Buffer>();

  constructor(file: Buffer) {
    const at = file.indexOf("BSJB");
    let place = at + 16 + file.readUInt32LE(at + 12);
    const streams = file.readUInt16LE(place + 2);
    place += 4;
    for (let i = 0; i < streams; i++) {
      const end = file.indexOf(0, place + 8);
      this.heaps.set(file.toString("latin1", place + 8, end), file.subarray(at + file.readUInt32LE(place), at + file.readUInt32LE(place) + file.readUInt32LE(place + 4)));
      place = end + 4 - ((end - place) % 4);
    }
    this.readTables(this.heaps.get("#~")!);
  }

  /** The rows of a table. Row 1 is the first one, as in the references. */
  all(table: number): readonly Row[] {
    return this.rows.get(table) ?? [];
  }

  row({ table, row }: Reference): Row {
    return this.all(table)[row - 1]!;
  }

  text(at: number): string {
    const heap = this.heaps.get("#Strings")!;
    return heap.toString("utf8", at, heap.indexOf(0, at));
  }

  blob(at: number): Buffer {
    const reader = new BlobReader(this.heaps.get("#Blob")!.subarray(at));
    const size = reader.number();
    return reader.take(size);
  }

  private readTables(bytes: Buffer): void {
    const heapSizes = bytes[6]!;
    const counts = new Map<number, number>();
    let place = 24;
    for (let table = 0; table < 64; table++) {
      if (!((bytes.readBigUInt64LE(8) >> BigInt(table)) & 1n)) continue;
      counts.set(table, bytes.readUInt32LE(place));
      place += 4;
    }
    const sizeOf = (column: Column): number => {
      if (typeof column === "number") return column;
      if (typeof column === "string") return heapSizes & { string: 1, guid: 2, blob: 4 }[column] ? 4 : 2;
      const [bits, tables] = "table" in column ? [0, [column.table]] : [column.tag, column.tables];
      return Math.max(...tables.map((table) => counts.get(table) ?? 0)) < 2 ** (16 - bits) ? 2 : 4;
    };
    for (const [table, count] of counts) {
      const columns = COLUMNS[table];
      if (!columns) throw new Error(`table ${table} is not known`);
      const sizes = columns.map(sizeOf);
      this.rows.set(table, Array.from({ length: count }, () => sizes.map((size) => {
        place += size;
        return size === 2 ? bytes.readUInt16LE(place - 2) : bytes.readUInt32LE(place - 4);
      })));
    }
  }
}

export const typeDefOrRef = (coded: number): Reference => ({ table: [2, 1, 27][coded & 3]!, row: coded >>> 2 });
export const attributeOwner = (coded: number): Reference => ({ table: ATTRIBUTE_OWNERS[coded & 31]!, row: coded >>> 5 });

export class BlobReader {
  private at = 0;
  constructor(private readonly bytes: Buffer) {}

  byte(): number { return this.bytes[this.at++]!; }
  /** Another one that starts at the place of this one. */
  again(): BlobReader { return new BlobReader(this.bytes.subarray(this.at)); }
  take(size: number): Buffer { return this.bytes.subarray(this.at, (this.at += size)); }

  /** ECMA-335 II.23.2: one, two or four bytes. */
  number(): number {
    const first = this.byte();
    if (first < 0x80) return first;
    if (first < 0xc0) return ((first & 0x3f) << 8) | this.byte();
    return ((first & 0x1f) << 24) | (this.byte() << 16) | (this.byte() << 8) | this.byte();
  }

  /** The text of an argument of an attribute. */
  text(): string { return this.take(this.number()).toString("utf8"); }
}
