import type { DebugType } from "../../loaders/index.ts";
import { decodeText } from "../listing/reference.ts";
import { integerText } from "./integerText.ts";
import { partsOf, type Shape, shapeOf, type Value } from "./shape.ts";
import type { ValueSource, ValueText } from "./valueSource.ts";

/** Bigger values that are not text are arrays and records, so this is an unknown type or a damaged file. */
const MAX_SIZE = 16;
const POINTER_SIZE = 8;

const number = (text: string): ValueText => ({ kind: "number", text, to: null });

/** The text of a value without parts. A string has no quotes yet. */
export function describeSimple(source: ValueSource, value: Value): ValueText {
  const { shape, at, size } = value;
  if (size === 0 || size > MAX_SIZE) return { kind: "plain", text: size === 0 ? "(not described)" : `(${size} bytes)`, to: null };
  const bytes = source.read(at, size);
  if (bytes.length < size) return { kind: "plain", text: source.missingAt?.(at) ?? "(not in memory)", to: null };
  if (size === POINTER_SIZE && (shape?.kind === "pointer" || shape?.kind === "function")) return source.describePointer(at, shape.kind === "pointer" && isCharacter(shapeOf(source.types, shape.of)));
  switch (shape?.kind) {
    case "enum": {
      const bits = value.bits?.count ?? size * 8;
      const found = readInteger(value, bytes);
      const name = shape.values.find((entry) => BigInt.asUintN(bits, entry.value) === found)?.name;
      return name ? { kind: "symbol", text: name, to: null } : number(integerText(found));
    }
    case "number": return number(numberText(shape, value, bytes));
    default: return number(integerText(readInteger(value, bytes)));
  }
}

/** The text in an array of characters. null: it is not an array of characters, or it has something else. */
export function readCharacters(source: ValueSource, { shape, at, size }: Value): string | null {
  if (shape?.kind !== "array" || shape.counts.length !== 1) return null;
  const element = shapeOf(source.types, shape.of);
  if (!isCharacter(element)) return null;
  const length = Math.min(size, source.maxText);
  if (source.isZero(at, length)) return "";
  const bytes = source.read(at, length);
  if (bytes.length < length) return null;
  return decodeTexts(bytes.subarray(0, bytes.findLastIndex((byte) => byte !== 0) + 1));
}

/**
 * The text of a string in Go, Rust or Zig: a record with only a pointer to bytes and how many there are.
 * null: it is something else.
 */
export function readSizedText(source: ValueSource, value: Value): ValueText | null {
  const { shape } = value;
  if (shape?.kind !== "struct" || shape.members.length !== 2) return null;
  const parts = partsOf(source.types, value)!;
  if (parts.count !== 2) return null;
  const [start, length] = [parts.at(0), parts.at(1)];
  if (start.shape?.kind !== "pointer" || length.shape?.kind !== "number" || length.size !== 8 || start.size !== 8) return null;
  const of = shapeOf(source.types, start.shape.of);
  if (of?.kind !== "number" || of.size !== 1n) return null;
  return source.readText(start.at, Number(readInteger(length, source.read(length.at, 8))));
}

export const isCharacter = (shape: Shape) => shape?.kind === "number" && shape.format === "character" && shape.size === 1n;

function decodeTexts(bytes: Uint8Array): string | null {
  const text = new TextDecoder().decode(bytes);
  return text.split("\0").every((part) => part !== "" && decodeText(new TextEncoder().encode(part)) !== null) ? text : null;
}

export function numberText({ format, size: ofType }: DebugType & { kind: "number" }, value: Pick<Value, "bits">, bytes: Uint8Array<ArrayBuffer>): string {
  const found = readInteger(value, bytes);
  const view = new DataView(bytes.buffer);
  if (format === "float" && ofType === 8n && bytes.length === 8) return String(view.getFloat64(0, true));
  if (format === "float" && ofType === 4n && bytes.length === 4) return shortFloat(view.getFloat32(0, true));
  if (format === "boolean" && found <= 1n) return found === 1n ? "true" : "false";
  if (format === "character" && found >= 0x20n && found < 0x7fn) return found === 0x27n ? "'\\''" : found === 0x5cn ? "'\\\\'" : `'${String.fromCharCode(Number(found))}'`;
  if (format === "signed") return String(BigInt.asIntN(value.bits?.count ?? bytes.length * 8, found));
  return integerText(found);
}

/** Without a sign. */
function readInteger({ bits }: Pick<Value, "bits">, bytes: Uint8Array): bigint {
  const all = bytes.reduceRight((sum, byte) => (sum << 8n) | BigInt(byte), 0n);
  return bits ? BigInt.asUintN(bits.count, all >> BigInt(bits.first)) : all;
}

/** With only the digits that a float has: 0.1 and not 0.10000000149011612. */
function shortFloat(value: number): string {
  for (let digits = 6; digits < 9; digits++) {
    const short = Number(value.toPrecision(digits));
    if (Math.fround(short) === value) return String(short);
  }
  return String(value);
}
