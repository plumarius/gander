import { type Image, withSourceNames } from "../../loaders/index.ts";
import { type Address, address } from "../../shared/index.ts";
import type { Functions } from "../discovery/functions.ts";
import type { Memory } from "../memory.ts";
import type { PointerIndex } from "../uses/pointerIndex.ts";
import { findTypeInfos, type TypeInfo } from "./typeInfos.ts";

const POINTER = 8n;
/** Before the first function, a table has how far the object starts and its type. Objects point after them. */
export const TABLE_HEADER = 2n * POINTER;
const TYPE = /^typeinfo for /;
const MAX_NAME = 4096;
/** The two destructors of a class without objects of its own are zeros. */
const MAX_ZEROS = 2;

/** What a C++ program keeps about a class to use it when it runs, also without symbols. */
export interface ClassInfo {
  name: string;
  typeInfo: Address;
  /** Where its table of virtual functions starts. null: only its type is here. */
  table: Address | null;
  /** null: it is not a function of this image, and `imported` can say which one it is. */
  virtual: readonly (Address | null)[];
  /** The names of those of other images. */
  imported: readonly (string | null)[];
  /** The names of all the classes that it comes from. */
  bases: readonly string[];
  /** The first class that it comes from, when this image has it. Both use the same places of the table. */
  base: Address | null;
}

/** Finds the classes with virtual functions, from the types that the compiler writes for `dynamic_cast` and exceptions. */
export function readClasses(image: Image, memory: Memory, pointers: PointerIndex, functions: Functions): ClassInfo[] {
  const types = findTypeInfos(image, memory, pointers);
  const names = withSourceNames(types.map(({ at }) => ({ name: `_ZTS${readName(memory, at)}` })));
  const named = types.flatMap((type, index) => {
    const { name, sourceName } = names[index]!;
    return name === sourceName ? [] : [{ ...type, name: sourceName.replace(/^typeinfo name for /, "") }]; // it only looked like a type
  });
  const slots = new Map(image.imports.flatMap((entry) => entry.slots.map((slot) => [slot, entry] as const)));
  const nameOf = new Map([
    ...image.symbols.filter(({ name }) => name.startsWith("_ZTI")).map(({ address, sourceName }) => [address, sourceName.replace(TYPE, "")] as const),
    ...named.map(({ at, name }) => [at, name] as const),
  ]);
  const tables = tablesOf(named, memory, pointers);
  const starts = new Set([...tables.values()].flat());
  // The compiler writes `DW.ref.typeinfo for Shape` and `DW.ref.__gxx_personality_v0` for exceptions. One after the other, they look like a table.
  const handlerSlots = new Set(image.handlerSlots);
  const sizes = new Map(image.symbols.flatMap(({ name, address, size }) => (name.startsWith("_ZTV") && size > 0n ? [[address, size]] : [])));
  // The next thing can also be a table of functions. Without a symbol, it starts where something refers to it. Objects only point to the first function.
  const isOther = (table: Address, place: Address) => {
    const size = sizes.get(table);
    if (size !== undefined) return place >= table + size;
    const offset = memory.offsetOf(place);
    return offset !== null && place > table + TABLE_HEADER && [functions.referencesTo(offset, offset + 1), pointers.to(offset, offset + 1)].some((uses) => !uses.next().done);
  };
  return named.flatMap(({ name, at, base, bases: places }): ClassInfo[] => {
    const bases = places.map((place) => slots.get(place)?.sourceName.replace(TYPE, "") ?? nameOf.get(memory.readPointer(place)!) ?? "?");
    const about = { name, typeInfo: at, base, bases };
    const found = (tables.get(at) ?? []).flatMap((table) => {
      const virtual: (Address | null)[] = [];
      let zeros = 0;
      for (let place = table + TABLE_HEADER; zeros <= MAX_ZEROS; place += POINTER) {
        const at = address(place);
        const imported = slots.get(at);
        const to = imported ? null : memory.readPointer(at);
        if (imported?.kind === "data" || imported?.name.startsWith("_ZTV")) break; // the next thing is a type
        if (starts.has(at) || handlerSlots.has(at) || isOther(table, at) || (to !== null && to !== 0n && !functions.has(to))) break;
        zeros = to === 0n ? zeros + 1 : 0;
        virtual.push(to === 0n ? null : to);
      }
      if (zeros > 0) virtual.splice(-zeros);
      return virtual.length === 0 ? [] : [{ ...about, table, virtual, imported: virtual.map((_, index) => slots.get(address(table + TABLE_HEADER + BigInt(index) * POINTER))?.sourceName ?? null) }];
    });
    return found.length > 0 ? found : [{ ...about, table: null, virtual: [], imported: [] }];
  });
}

/** The places with zero before a pointer to each type. A class with many bases has more tables, for the other parts of the object, which do not start with zero. */
function tablesOf(types: readonly TypeInfo[], memory: Memory, pointers: PointerIndex): Map<Address, Address[]> {
  const uses = new Set(types.flatMap(({ bases }) => bases));
  return new Map(types.map(({ at }) => {
    const offset = memory.offsetOf(at)!;
    return [at, Array.from(pointers.to(offset, offset + 1), ({ at: place }) => place)
      .filter((place) => !uses.has(place) && memory.isZero(address(place - POINTER), Number(POINTER)))
      .map((place) => address(place - POINTER))];
  }));
}

/** The name as the compiler encodes it, such as `5Shape`. */
function readName(memory: Memory, typeInfo: Address): string {
  const at = memory.readPointer(address(typeInfo + POINTER));
  const bytes = at === null ? new Uint8Array() : memory.read(at, MAX_NAME);
  const end = bytes.indexOf(0);
  // A `*` says that other files can have another class with the name.
  return end < 1 ? "" : Buffer.from(bytes.subarray(0, end)).toString("latin1").replace(/^\*/, "");
}

/**
 * Names for what has no symbol: the types, the tables, and each virtual function by its place, as in `Shape::virtual_2`.
 * The class is the first one that has the function, because the ones that come from it have it too.
 */
export function namesOfClasses(classes: readonly ClassInfo[]): Map<Address, string> {
  const names = new Map<Address, string>();
  const byType = new Map(classes.map((entry) => [entry.typeInfo, entry]));
  const owners = new Map<Address, Set<string>>();
  for (const entry of classes) {
    names.set(entry.typeInfo, `typeinfo for ${entry.name}`);
    if (entry.table !== null) names.set(entry.table, `vtable for ${entry.name}`);
    for (const [index, at] of entry.virtual.entries()) {
      if (at === null) continue;
      let owner = entry;
      const seen = new Set([owner]);
      for (let base = byType.get(entry.base!); base?.virtual[index] === at && !seen.has(base); base = byType.get(base.base!)) seen.add(owner = base);
      const known = owners.get(at);
      const name = `${owner.name}::virtual_${index}`;
      if (known) known.add(name);
      else owners.set(at, new Set([name]));
    }
  }
  // The linker can put equal functions of classes that have nothing in common at one address.
  for (const [at, [name, ...others]] of owners) if (others.length === 0) names.set(at, name!);
  return names;
}
