import { type Address, address } from "../../shared/index.ts";

/** Must match `NONE` in reader/src/output.rs. */
export const NONE = 0xffff_ffff;

/** A table that the reader wrote. Its numbers have 32 bits, and a wide one takes two of them. */
export class Table {
  readonly count: number;

  constructor(private readonly words: Uint32Array, private readonly fields: number) {
    this.count = words.length / fields;
  }

  number(row: number, field: number): number {
    return this.words[row * this.fields + field]!;
  }

  /** null: the reader wrote NONE. */
  optional(row: number, field: number): number | null {
    const value = this.number(row, field);
    return value === NONE ? null : value;
  }

  wide(row: number, field: number): bigint {
    return BigInt(this.number(row, field)) | (BigInt(this.number(row, field + 1)) << 32n);
  }

  signed(row: number, field: number): bigint {
    return BigInt.asIntN(64, this.wide(row, field));
  }

  address(row: number, field: number): Address {
    return address(this.wide(row, field));
  }

  /** The rows from `first`, as their numbers. */
  static rows(first: number, count: number): number[] {
    return Array.from({ length: count }, (_, i) => first + i);
  }
}

/** The numbers of fields must match `Output::finish` in reader/src/output.rs, and so must the order. */
const FIELDS = { functions: 7, ranges: 4, rows: 4, types: 10, children: 7, variables: 8, locations: 8, pieces: 8, calls: 4, arguments: 8, bytes: 0, text: 0, textStarts: 1, problems: 1, splitFiles: 2, symbols: 4 };

type TableName = keyof typeof FIELDS;
/** What the reader wrote in each table. Each one starts at a multiple of 4. */
export type TableBytes = Readonly<Record<TableName, Uint8Array<ArrayBuffer>>>;
const TABLE_NAMES = Object.keys(FIELDS) as TableName[];

/** Copies the tables, because the memory of the reader is thrown away. */
export function copyTables(memory: ArrayBuffer, result: number): TableBytes {
  const places = new Uint32Array(memory, result, TABLE_NAMES.length * 2);
  return Object.fromEntries(TABLE_NAMES.map((name, i) => [name, new Uint8Array(memory.slice(places[i * 2]!, places[i * 2]! + places[i * 2 + 1]!))])) as unknown as TableBytes;
}

export class Tables {
  readonly functions: Table;
  readonly ranges: Table;
  readonly rows: Table;
  readonly types: Table;
  readonly children: Table;
  readonly variables: Table;
  readonly locations: Table;
  readonly pieces: Table;
  readonly calls: Table;
  readonly arguments: Table;
  /** Expressions and values of the debug information. For a PDB, its GUID and its age. */
  readonly bytes: Uint8Array;
  readonly problems: Table;
  readonly splitFiles: Table;
  readonly symbols: Table;
  private readonly textStarts: Table;
  private readonly text: Uint8Array;
  private readonly known = new Map<number, string>();
  private readonly decoder = new TextDecoder();

  constructor(bytes: TableBytes) {
    const table = (name: TableName) => new Table(new Uint32Array(bytes[name].buffer, bytes[name].byteOffset, bytes[name].length / 4), FIELDS[name]);
    this.functions = table("functions");
    this.ranges = table("ranges");
    this.rows = table("rows");
    this.types = table("types");
    this.children = table("children");
    this.variables = table("variables");
    this.locations = table("locations");
    this.pieces = table("pieces");
    this.calls = table("calls");
    this.arguments = table("arguments");
    this.bytes = bytes.bytes;
    this.problems = table("problems");
    this.splitFiles = table("splitFiles");
    this.symbols = table("symbols");
    this.textStarts = table("textStarts");
    this.text = bytes.text;
  }

  string(index: number): string {
    let value = this.known.get(index);
    if (value === undefined) {
      value = this.decoder.decode(this.text.subarray(this.textStarts.number(index, 0), this.textStarts.number(index + 1, 0)));
      this.known.set(index, value);
    }
    return value;
  }

  name(index: number | null): string | null {
    return index === null ? null : this.string(index);
  }
}
