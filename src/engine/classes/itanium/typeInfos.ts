import { findDataParts, type Image } from "../../../loaders/index.ts";
import { type Address, address } from "../../../shared/index.ts";
import type { Memory } from "../../memory.ts";
import type { PointerIndex } from "../../uses/pointerIndex.ts";

/** Where the C++ standard library says that a type has no base, one base, or many. */
const KINDS = { none: "N10__cxxabiv117__class_type_infoE", one: "N10__cxxabiv120__si_class_type_infoE", many: "N10__cxxabiv121__vmi_class_type_infoE" };
type Kind = keyof typeof KINDS;

const AFTER_NAME = 16n;
const FIRST_OF_MANY = 24n;
const BASE_SIZE = 16n;
/** Of the number that comes with each base, the lowest bits are flags. The rest is where the base starts in the object. */
const OFFSET_SHIFT = 8;
const VIRTUAL_BASE = 1n;
const MAX_BASES = 1000;

/** What the compiler writes about a class: which kind it is, its name, and its bases. */
export interface TypeInfo {
  at: Address;
  /** The places of the pointers to its bases. */
  bases: readonly Address[];
  /** The base at the start of the object. null: there is none, or another image has it. */
  base: Address | null;
}

/** Each type starts with a pointer into the table of the class that says its kind. */
export function findTypeInfos(image: Image, memory: Memory, pointers: PointerIndex): TypeInfo[] {
  const found = new Map<Address, TypeInfo>();
  const tables = Object.entries(KINDS).map(([kind, name]) => ({ kind: kind as Kind, symbol: `_ZTV${name}`, name }));
  for (const { kind, symbol, name } of tables) {
    const places = image.imports.filter((entry) => entry.name === symbol).flatMap(({ slots }) => slots);
    const inFile = image.symbols.filter((entry) => entry.name === symbol && entry.address !== 0n).map(({ address }) => address);
    // A static program has that class inside, and its name is there without symbols too.
    if (places.length + inFile.length === 0) inFile.push(...tablesNamed(name, image, memory, pointers));
    for (const table of new Set(inFile)) places.push(...pointersTo(address(table + AFTER_NAME), memory, pointers));
    for (const at of places) found.set(at, readTypeInfo(at, kind, memory));
  }
  return [...found.values()];
}

function readTypeInfo(at: Address, kind: Kind, memory: Memory): TypeInfo {
  if (kind === "none") return { at, bases: [], base: null };
  const placeOf = (index: number) => address(at + (kind === "one" ? AFTER_NAME : FIRST_OF_MANY + BigInt(index) * BASE_SIZE));
  const count = kind === "one" ? 1 : Math.min(MAX_BASES, Math.max(0, memory.readInt32(address(at + AFTER_NAME + 4n)) ?? 0));
  const bases = Array.from({ length: count }, (_, index) => placeOf(index));
  const first = kind === "one" ? bases[0] : bases.find((place) => {
    const flags = memory.readPointer(address(place + 8n));
    return flags !== null && flags >> BigInt(OFFSET_SHIFT) === 0n && (flags & VIRTUAL_BASE) === 0n;
  });
  return { at, bases, base: first === undefined ? null : memory.readPointer(first) };
}

/** The tables of the class that has a name: a type points to the name, and a table to the type. */
function tablesNamed(name: string, image: Image, memory: Memory, pointers: PointerIndex): Address[] {
  const text = Buffer.from(`${name}\0`);
  return findDataParts(image).flatMap(({ address: start, source }) => {
    const at = Buffer.from(memory.read(start, Number(source.size)) as Uint8Array<ArrayBuffer>).indexOf(text);
    return at < 0 ? [] : pointersTo(address(start + BigInt(at)), memory, pointers);
  }).flatMap((place) => pointersTo(address(place - 8n), memory, pointers)).filter((place) => memory.isZero(address(place - 8n), 8)).map((place) => address(place - 8n));
}

function pointersTo(to: Address, memory: Memory, pointers: PointerIndex): Address[] {
  const offset = memory.offsetOf(to);
  return offset === null ? [] : Array.from(pointers.to(offset, offset + 1), ({ at }) => at);
}
