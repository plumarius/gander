import type { Address } from "../../../shared/index.ts";
import type { BaseClass } from "./rtti.ts";

/**
 * The base that the symbol of each table has, as in `Square::`vftable'{for `Named'}`, by the offset of the table. null: it has none.
 * The compiler goes from the bases to the classes that come from them. When more than one table of a class has no base yet, each of them gets the class
 * that it comes from. So a class can have one table without a base next to others that have one, and the base does not have to be a direct one.
 * A symbol can have more bases after the first one, and its source name leaves them out.
 */
export function findParts(root: BaseClass, tables: ReadonlySet<number>): ReadonlyMap<number, Address | null> {
  const starts = startsOfVirtualBases(root, tables);
  return starts ? partsOf(root, tables, starts) : new Map();
}

function partsOf(entry: BaseClass, tables: ReadonlySet<number>, starts: ReadonlyMap<number, number>): Map<number, Address | null> {
  const parts = new Map<number, Address | null>();
  const from = new Map<number, Address>();
  for (const base of entry.bases) {
    for (const [offset, part] of partsOf(base, tables, starts)) {
      // Two bases can have the same virtual one, and the first of them counts. A base without data can be at the same place as the next one, which has the table.
      if (parts.has(offset) && offset >= Math.min(...starts.values())) continue;
      parts.set(offset, part);
      from.set(offset, base.type);
    }
  }
  const start = entry.virtualBase === null ? entry.offset : (starts.get(entry.virtualBase) ?? NaN) + entry.offset;
  if (tables.has(start) && !parts.has(start)) {
    parts.set(start, null);
    from.set(start, entry.type);
  }
  const unnamed = [...parts].filter(([, part]) => part === null);
  if (unnamed.length > 1) for (const [offset] of unnamed) parts.set(offset, from.get(offset)!);
  return parts;
}

/**
 * Where each virtual base starts. The hierarchy does not say it, but they are after all the others and in order, so they have the tables that are left.
 * null: these are not enough to know which one is of each base.
 */
function startsOfVirtualBases(root: BaseClass, tables: ReadonlySet<number>): Map<number, number> | null {
  const [fixed, moved, order] = [new Set<number>(), new Map<number, number[]>(), new Set<number>()];
  const add = ({ offset, virtualBase, bases }: BaseClass, parent: number | null) => {
    for (const base of bases) add(base, virtualBase);
    if (virtualBase === null) fixed.add(offset);
    else moved.set(virtualBase, [...moved.get(virtualBase) ?? [], offset]);
    if (virtualBase !== null && virtualBase !== parent) order.add(virtualBase); // after the virtual bases of its own
  };
  add(root, null);
  let left = [...tables.difference(fixed)].sort((a, b) => a - b);
  const starts = new Map<number, number>();
  if (left.length === 0) return starts; // the virtual ones have no functions
  for (const virtualBase of order) {
    const start = left[0];
    if (start === undefined) return null;
    starts.set(virtualBase, start);
    left = left.filter((offset) => !moved.get(virtualBase)!.includes(offset - start));
  }
  return left.length === 0 ? starts : null;
}
