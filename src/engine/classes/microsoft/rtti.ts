import { type Image, peOf, withSourceNames } from "../../../loaders/index.ts";
import { type Address, address } from "../../../shared/index.ts";
import type { Memory } from "../../memory.ts";
import type { PointerIndex } from "../../uses/pointerIndex.ts";

const POINTER = 8n;
/** The version of the locators for 64 bits, where the addresses are distances from the start of the image. */
const SIGNATURE = 1;
const MAX_BASES = 1000;
/** Of all the hierarchies together. In a damaged file, thousands of them can use the same bytes. */
const MAX_ALL_BASES = 500_000;
const MAX_NAME = 4096;

/** A class in the hierarchy of another one. */
export interface BaseClass {
  type: Address;
  /** Where it starts in the object, or in its virtual base. */
  offset: number;
  /** The number of the virtual base that it is, or that has it. null: it is always at the same place. */
  virtualBase: number | null;
  /** The ones that it comes from directly, in order. */
  bases: readonly BaseClass[];
}

/** A table with RTTI. */
export interface TypedTable {
  table: Address;
  type: Address;
  /** Where the part of the object that uses the table starts. */
  offset: number;
  /** null: the file is damaged. */
  hierarchy: BaseClass | null;
}

/**
 * The tables that the compiler of Microsoft wrote with RTTI. Before each one there is a pointer to its "complete object locator",
 * which also has its own address. No other data has that by chance.
 */
export function findTypedTables(image: Image, memory: Memory, pointers: PointerIndex): TypedTable[] {
  const start = peOf(image) && image.mappings[0]?.address;
  if (start == null) return []; // only these files have distances from the start of the image
  const reader = new RttiReader(memory, start);
  const hierarchies = new Map<Address, BaseClass | null>();
  return reader.locators(pointers).map(({ at, locator }) => {
    const [offset, type, place] = [memory.readInt32(address(locator + 4n))! >>> 0, reader.follow(address(locator + 12n))!, reader.follow(address(locator + 16n))!];
    if (!hierarchies.has(place)) hierarchies.set(place, reader.hierarchyAt(place));
    const hierarchy = hierarchies.get(place)!;
    return { table: address(at + POINTER), type, offset, hierarchy: hierarchy?.type === type ? hierarchy : null };
  });
}

/** The names of classes by the address of their type. The ones that nobody can read are left out. */
export function namesOfTypes(types: Iterable<Address>, memory: Memory): Map<Address, string> {
  const encoded = Array.from(types, (at) => {
    const bytes = memory.read(address(at + 2n * POINTER), MAX_NAME);
    // `.?AVShape@@` is the start of the symbol of the type, which is `??_R0?AVShape@@@8`.
    return { at, name: `??_R0${Buffer.from(bytes.subarray(1, Math.max(1, bytes.indexOf(0)))).toString("latin1")}@8` };
  });
  return new Map(withSourceNames(encoded).flatMap(({ at, name, sourceName }) => (name === sourceName ? [] : [[at, sourceName.replace(/ `RTTI Type Descriptor'$/, "")]])));
}

class RttiReader {
  private left = MAX_ALL_BASES;

  constructor(private readonly memory: Memory, private readonly start: Address) {}

  /** The address that is here as a distance from the start of the image. */
  follow(at: Address): Address | null {
    const distance = this.memory.readInt32(at);
    return distance === null ? null : address(this.start + BigInt(distance >>> 0));
  }

  locators(pointers: PointerIndex): { at: Address; locator: Address }[] {
    const found: { at: Address; locator: Address }[] = [];
    let [last, isLocator] = [null as Address | null, false];
    // They are in order of what they point to, so nothing is read many times.
    for (const { at, to } of pointers.to(0, Infinity)) {
      if (to !== last) [last, isLocator] = [to, this.memory.readInt32(to) === SIGNATURE && this.follow(address(to + 20n)) === to];
      if (isLocator) found.push({ at, locator: to });
    }
    return found;
  }

  /** The class and all the ones that it comes from: each one goes before its own bases, and says how many they are. */
  hierarchyAt(at: Address): BaseClass | null {
    const [count, list] = [this.memory.readInt32(address(at + 8n)), this.follow(address(at + 12n))];
    if (count === null || list === null || count < 1 || count > MAX_BASES || count > this.left) return null;
    this.left -= count;
    const all = Array.from({ length: count }, (_, index) => this.baseAt(this.follow(address(list + 4n * BigInt(index)))));
    const read = (index: number, end: number): BaseClass | null => {
      const entry = all[index];
      if (!entry || entry.contained < 0 || index + entry.contained >= end) return null;
      const { contained, ...about } = entry;
      const bases: BaseClass[] = [];
      for (let next = index + 1; next <= index + contained; next += 1 + all[next]!.contained) {
        const base = read(next, index + 1 + contained);
        if (!base) return null;
        bases.push(base);
      }
      return { ...about, bases };
    };
    return all[0]?.contained === count - 1 ? read(0, count) : null;
  }

  private baseAt(at: Address | null): Omit<BaseClass, "bases"> & { contained: number } | null {
    const type = at && this.follow(at);
    const [contained, offset, place, virtualBase] = at ? [4n, 8n, 12n, 16n].map((skip) => this.memory.readInt32(address(at + skip))) : [];
    if (!type || contained == null || offset == null || place == null || virtualBase == null) return null;
    return { type, contained, offset, virtualBase: place === -1 ? null : virtualBase };
  }
}
