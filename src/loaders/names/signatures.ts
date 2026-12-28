import type { DebugType, NumberFormat, TypeId, TypeTable } from "../debug/types.ts";
import { readAll } from "./sourceNames.ts";

/** What a name of Microsoft says about a function: all the types that its declaration has. Those of other compilers do not say what it returns. */
export interface NamedSignature {
  /** It is the first of the parameters. */
  hasObject: boolean;
  /** The caller gives a place for the result, after the object. null: the type or the size of the result decides it, and the name does not say it. */
  hasResultPlace: boolean | null;
  /** null: nothing. */
  returns: TypeId | null;
  parameters: readonly (TypeId | null)[];
  variadic: boolean;
  /** A class is of the kind "other", because the name says nothing of what it has. */
  types: TypeTable;
}

/** Of the DWARF, as the other types of the kind "other" have. */
const CLASS = 0x13;
const NO_TAG = 0;

/** On Windows, where a `long` has 4 bytes. */
const NUMBERS = new Map<string, [size: number, format: NumberFormat, name?: string]>(Object.entries({
  bool: [1, "boolean"], char: [1, "character"], "signed char": [1, "signed"], "unsigned char": [1, "unsigned"], char8_t: [1, "character"], char16_t: [2, "character"], char32_t: [4, "character"],
  wchar_t: [2, "character"], short: [2, "signed"], "unsigned short": [2, "unsigned"], int: [4, "signed"], "unsigned int": [4, "unsigned"], long: [4, "signed"], "unsigned long": [4, "unsigned"],
  __int64: [8, "signed", "long long"], "unsigned __int64": [8, "unsigned", "unsigned long long"], float: [4, "float"], double: [8, "float"], "long double": [8, "float"],
}));
/** The compiler knows these, and they go in registers of their own: `__m128`, `__m256i` or `__m512d`. */
const VECTOR = /^__m(128|256|512)/;
const SMALL_VECTOR = "__m64";

/** null: it is not the name of a function, or the name is damaged. */
export function readSignature(name: string): NamedSignature | null {
  if (!name.startsWith("?")) return null; // most names of a file for Linux
  const text = readAll([name], "read_signatures").get(name);
  return text === undefined ? null : new TypeReader(text.split("\n")).signature();
}

/** Reads what `writeType` of `demangler/demangle.cpp` writes: a line for each type, and then those of the ones that it is made of. */
class TypeReader {
  private readonly all: DebugType[] = [];
  private next = 0;

  constructor(private readonly lines: readonly string[]) {}

  signature(): NamedSignature | null {
    const [owner, place] = [this.lines[this.next++], this.lines[this.next++]];
    const id = this.type();
    const type = id === null ? undefined : this.all[id];
    if (type?.kind !== "function" || this.next !== this.lines.length - 1) return null; // a damaged name can have more lines
    const { returns, parameters, variadic } = type;
    return { hasObject: owner === "method", hasResultPlace: place === "" ? null : place === "y", returns, parameters, variadic, types: { ids: this.all.keys() as Iterable<TypeId>, get: (id) => this.all[id]! } };
  }

  /** null: void. */
  private type(): TypeId | null {
    const line = this.lines[this.next++] ?? "";
    const space = line.indexOf(" ");
    const [word, rest] = space < 0 ? [line, ""] : [line.slice(0, space), line.slice(space + 1)];
    switch (word) {
      case "void": return null;
      case "const": case "volatile": return this.add({ kind: "qualified", qualifier: word, of: this.type() });
      case "pointer": return this.add({ kind: "pointer", syntax: rest as "*", of: this.type() });
      case "array": return this.add({ kind: "array", of: this.type(), counts: rest.split(" ").map((count) => (/^\d+$/.test(count) ? BigInt(count) : null)) });
      // The name has the same letter for one of 1 byte and for one of 8.
      case "enum": return this.add({ kind: "enum", name: rest, size: null, declared: null, values: [] });
      case "class": return this.classOf(rest);
      case "other": return this.add({ kind: "other", name: rest, tag: NO_TAG });
      case "function": {
        const [count, more] = rest.split(" ");
        const returns = this.type();
        const parameters: (TypeId | null)[] = [];
        while (parameters.length < Number(count) && this.next < this.lines.length) parameters.push(this.type());
        return this.add({ kind: "function", returns, parameters, variadic: more !== undefined });
      }
    }
    const [size, format, name = line] = NUMBERS.get(line) ?? [];
    return this.add(size === undefined ? { kind: "other", name: line, tag: NO_TAG } : { kind: "number", name, size: BigInt(size), format: format! });
  }

  private classOf(name: string): TypeId {
    if (name === SMALL_VECTOR) return this.add({ kind: "number", name, size: 8n, format: "unsigned" });
    const bits = VECTOR.exec(name)?.[1];
    if (bits === undefined) return this.add({ kind: "other", name, tag: CLASS });
    const float = this.add({ kind: "number", name: "float", size: 4n, format: "float" });
    return this.add({ kind: "alias", name, of: this.add({ kind: "array", of: float, counts: [BigInt(bits) / 32n] }), declared: null });
  }

  private add(type: DebugType): TypeId {
    return this.all.push(type) - 1 as TypeId;
  }
}
