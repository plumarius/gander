/** What the metadata of Microsoft says, in terms of C. */
import { attributeOwner, BlobReader, type Metadata, type Reference, TABLE, typeDefOrRef } from "./metadata.ts";

export type CType =
  | { kind: "base"; name: string; isConst?: boolean }
  /** A type of this file: its row in the table of types. */
  | { kind: "own"; row: number; isConst?: boolean }
  /** A type of another file, by its name. */
  | { kind: "other"; name: string; isConst?: boolean }
  | { kind: "pointer"; to: CType; isConst?: boolean }
  /** A pointer to a function. */
  | { kind: "callback"; prototype: Prototype; isConst?: boolean }
  | { kind: "array"; of: CType; count: number; isConst?: boolean };

export interface Parameter { name: string; type: CType }
export interface Prototype { returns: CType; parameters: Parameter[]; variadic: boolean }
export interface Field { name: string; type: CType; bits: { name: string; count: number; start: number }[] }
export type Definition =
  | { kind: "record"; isUnion: boolean; pack: number; align: number; fields: Field[] }
  | { kind: "enum"; base: CType; values: { name: string; value: bigint }[] }
  | { kind: "alias"; of: CType }
  | { kind: "callback"; prototype: Prototype }
  | { kind: "interface"; base: CType | null; methods: { name: string; prototype: Prototype }[] };
export interface Exported { name: string; library: string; prototype: Prototype }

const BASE: Record<number, string> = { 1: "void", 2: "_Bool", 3: "wchar_t", 4: "char", 5: "unsigned char", 6: "short", 7: "unsigned short", 8: "int", 9: "unsigned int", 10: "long long", 11: "unsigned long long", 12: "float", 13: "double", 24: "long long", 25: "unsigned long long" };
const X64 = 2;
const EXPLICIT = 0x10;
const INTERFACE = 0x20;

export class Declarations {
  readonly functions: Exported[] = [];
  /** The rows of the types that are not inside of another one, for x86-64. */
  readonly byName = new Map<string, number>();
  private readonly attributes = new Map<string, { name: string; value: BlobReader }[]>();
  private readonly inside = new Map<number, number[]>();
  private readonly parents = new Map<number, Reference>();
  private readonly byFullName = new Map<string, number>();
  private readonly packs: Map<number, number>;

  constructor(private readonly file: Metadata) {
    for (const [owner, constructor, value] of file.all(TABLE.attribute)) {
      const { table, row } = attributeOwner(owner!);
      const reader = new BlobReader(file.blob(value!));
      reader.take(2);
      const key = `${table}:${row}`;
      const known = this.attributes.get(key) ?? [];
      known.push({ name: this.attributeName(constructor!), value: reader });
      this.attributes.set(key, known);
    }
    const nested = new Set<number>();
    for (const [inner, outer] of file.all(TABLE.nestedClass)) {
      nested.add(inner!);
      this.inside.set(outer!, [...(this.inside.get(outer!) ?? []), inner!]);
    }
    for (const [type, base] of file.all(TABLE.interfaceImpl)) if (!this.parents.has(type!)) this.parents.set(type!, typeDefOrRef(base!));
    this.packs = new Map(file.all(TABLE.classLayout).map(([pack, , type]) => [type!, pack!]));
    file.all(TABLE.typeDef).forEach(([, name, space], i) => {
      const row = i + 1;
      if (nested.has(row) || !this.isForX64(TABLE.typeDef, row)) return;
      const text = file.text(name!);
      this.byFullName.set(`${file.text(space!)}.${text}`, row);
      if (!this.byName.has(text) && this.isType(row)) this.byName.set(text, row);
    });
    this.readFunctions();
  }

  nameOf(row: number): string {
    return this.file.text(this.file.row({ table: TABLE.typeDef, row })[1]!);
  }

  define(row: number): Definition {
    const [flags, , , base] = this.file.row({ table: TABLE.typeDef, row });
    if (flags! & INTERFACE) {
      const parent = this.parents.get(row);
      return { kind: "interface", base: parent ? this.resolve(parent) : null, methods: this.methodsOf(row) };
    }
    const kind = this.referenceName(typeDefOrRef(base!));
    if (kind === "MulticastDelegate") return { kind: "callback", prototype: this.methodsOf(row)[0]!.prototype };
    const fields = this.span(TABLE.typeDef, row, 4, TABLE.field);
    if (kind === "Enum") return this.readEnum(fields);
    if (this.hasAttribute(TABLE.typeDef, row, "NativeTypedefAttribute")) return { kind: "alias", of: this.readField(fields[0]!).type };
    return {
      kind: "record", isUnion: (flags! & EXPLICIT) !== 0, pack: this.packs.get(row) ?? 0, align: this.attribute(TABLE.typeDef, row, "AlignmentAttribute")?.take(4).readInt32LE() ?? 0,
      // Without the constants, which take no space.
      fields: fields.filter((at) => !(this.file.row({ table: TABLE.field, row: at })[0]! & 0x40)).map((at) => this.readField(at)),
    };
  }

  private fields: { name: string; type: string | null; value: bigint }[] | null = null;
  /** The constants outside of an enum. `type`: the name of theirs. */
  constantFields(): readonly { name: string; type: string | null; value: bigint }[] {
    return (this.fields ??= [...this.constants].map(([at, value]) => {
      const { name, type } = this.readField(at);
      return { name, value, type: type.kind === "own" ? this.nameOf(type.row) : type.kind === "other" ? type.name : null };
    }));
  }

  private isType(row: number): boolean {
    const [flags, , , base] = this.file.row({ table: TABLE.typeDef, row });
    return (flags! & INTERFACE) !== 0 || (base !== 0 && ["ValueType", "Enum", "MulticastDelegate"].includes(this.referenceName(typeDefOrRef(base!))));
  }

  private readFunctions(): void {
    for (const [, member, symbol, library] of this.file.all(TABLE.implMap)) {
      const row = member! >>> 1;
      if (!this.isForX64(TABLE.method, row)) continue;
      this.functions.push({ name: this.file.text(symbol!), library: this.file.text(this.file.row({ table: TABLE.moduleRef, row: library! })[0]!), prototype: this.readMethod(row).prototype });
    }
  }

  private methodsOf(row: number): { name: string; prototype: Prototype }[] {
    const isReal = (method: number) => this.file.text(this.file.row({ table: TABLE.method, row: method })[3]!) !== ".ctor" && this.isForX64(TABLE.method, method);
    return this.span(TABLE.typeDef, row, 5, TABLE.method).filter(isReal).map((method) => this.readMethod(method));
  }

  private readMethod(row: number): { name: string; prototype: Prototype } {
    const [, , , name, signature] = this.file.row({ table: TABLE.method, row });
    const prototype = this.readPrototype(new BlobReader(this.file.blob(signature!)));
    const described = new Map(this.span(TABLE.method, row, 5, TABLE.param).map((at) => [this.file.row({ table: TABLE.param, row: at })[1]!, at]));
    const parameters = prototype.parameters.map(({ name, type }, i): Parameter => {
      const at = described.get(i + 1);
      if (at === undefined) return { name, type };
      return { name: this.file.text(this.file.row({ table: TABLE.param, row: at })[2]!), type: this.hasAttribute(TABLE.param, at, "ConstAttribute") ? withConst(type) : type };
    });
    return { name: this.file.text(name!), prototype: { ...prototype, parameters } };
  }

  private readPrototype(reader: BlobReader): Prototype {
    const variadic = (reader.byte() & 0xf) === 5;
    const count = reader.number();
    const returns = this.readType(reader);
    return { returns, parameters: Array.from({ length: count }, (_, i) => ({ name: `a${i + 1}`, type: this.readType(reader) })), variadic };
  }

  private readField(row: number): Field {
    const [, name, signature] = this.file.row({ table: TABLE.field, row });
    const reader = new BlobReader(this.file.blob(signature!));
    reader.byte();
    const type = this.readType(reader);
    const bits = (this.attributes.get(`${TABLE.field}:${row}`) ?? []).filter((attribute) => attribute.name === "NativeBitfieldAttribute").map(({ value }) => {
      const reader = value.again();
      const field = reader.text();
      const numbers = reader.take(16);
      return { name: field, start: Number(numbers.readBigInt64LE(0)), count: Number(numbers.readBigInt64LE(8)) };
    });
    return { name: this.file.text(name!), type: this.hasAttribute(TABLE.field, row, "ConstAttribute") ? withConst(type) : type, bits };
  }

  private readEnum(fields: readonly number[]): Definition {
    const constants = this.constants;
    const [base, ...values] = fields;
    return { kind: "enum", base: this.readField(base!).type, values: values.flatMap((at) => (constants.has(at) ? [{ name: this.file.text(this.file.row({ table: TABLE.field, row: at })[1]!), value: constants.get(at)! }] : [])) };
  }

  private known: Map<number, bigint> | null = null;
  private get constants(): Map<number, bigint> {
    return (this.known ??= new Map(this.file.all(TABLE.constant).flatMap(([type, owner, value]) => {
      const bytes = this.file.blob(value!);
      const isNumber = type! >= 4 && type! <= 11;
      if ((owner! & 3) !== 0 || !isNumber) return [];
      const bits = bytes.length * 8;
      const number = bytes.reduceRight((sum, byte) => (sum << 8n) | BigInt(byte), 0n);
      return [[owner! >>> 2, type! % 2 === 0 ? BigInt.asIntN(bits, number) : number] as const];
    })));
  }

  private readType(reader: BlobReader): CType {
    const element = reader.byte();
    if (element === 0x0f || element === 0x10) return { kind: "pointer", to: this.readType(reader) };
    if (element === 0x11 || element === 0x12) return this.resolve(typeDefOrRef(reader.number()));
    if (element === 0x1b) return { kind: "callback", prototype: this.readPrototype(reader) };
    if (element === 0x1f || element === 0x20) {
      reader.number();
      return withConst(this.readType(reader));
    }
    if (element === 0x14) {
      const of = this.readType(reader);
      reader.number();
      const counts = Array.from({ length: reader.number() }, () => reader.number());
      for (let i = reader.number(); i > 0; i--) reader.number();
      return counts.reduceRight((type: CType, count): CType => ({ kind: "array", of: type, count }), of);
    }
    const name = BASE[element];
    if (!name) throw new Error(`the type 0x${element.toString(16)} is not known`);
    return { kind: "base", name };
  }

  private resolve(reference: Reference): CType {
    const row = reference.table === TABLE.typeDef ? reference.row : this.findRow(reference);
    if (row === null) return { kind: "other", name: this.referenceName(reference) };
    return (this.file.row({ table: TABLE.typeDef, row })[0]! & INTERFACE) ? { kind: "pointer", to: { kind: "own", row } } : { kind: "own", row };
  }

  private findRow(reference: Reference): number | null {
    const [scope, name, space] = this.file.row(reference);
    // Inside of another type. Its name alone is not enough.
    if ((scope! & 3) === 3) {
      const outer = this.findRow({ table: TABLE.typeRef, row: scope! >>> 2 });
      return outer === null ? null : this.inside.get(outer)?.find((row) => this.nameOf(row) === this.file.text(name!)) ?? null;
    }
    return this.byFullName.get(`${this.file.text(space!)}.${this.file.text(name!)}`) ?? null;
  }

  private referenceName(reference: Reference): string {
    return this.file.text(this.file.row(reference)[1]!);
  }

  /** The rows of another table that a row owns: from its own first one to the first one of the next row. */
  private span(table: number, row: number, column: number, owned: number): number[] {
    const start = this.file.row({ table, row })[column]!;
    const end = this.file.all(table)[row]?.[column] ?? this.file.all(owned).length + 1;
    return Array.from({ length: end - start }, (_, i) => start + i);
  }

  private isForX64(table: number, row: number): boolean {
    const processors = this.attribute(table, row, "SupportedArchitectureAttribute");
    return !processors || (processors.take(4).readInt32LE() & X64) !== 0;
  }

  private hasAttribute(table: number, row: number, name: string): boolean {
    return this.attribute(table, row, name) !== undefined;
  }

  private attribute(table: number, row: number, name: string): BlobReader | undefined {
    return this.attributes.get(`${table}:${row}`)?.find((attribute) => attribute.name === name)?.value.again();
  }

  private attributeName(constructor: number): string {
    const parent = this.file.row({ table: TABLE.memberRef, row: constructor >>> 3 })[0]!;
    return this.referenceName({ table: [TABLE.typeDef, TABLE.typeRef][parent & 7]!, row: parent >>> 3 });
  }
}

/** `const` of a parameter is about what it points to, as in `const wchar_t *`. */
function withConst(type: CType): CType {
  if (type.kind === "pointer") return { ...type, to: { ...type.to, isConst: true } };
  return { ...type, isConst: true };
}
