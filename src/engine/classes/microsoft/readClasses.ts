import type { Image } from "../../../loaders/index.ts";
import { type Address, address } from "../../../shared/index.ts";
import type { Code } from "../../code/code.ts";
import type { Functions } from "../../discovery/functions.ts";
import type { Memory } from "../../memory.ts";
import type { PointerIndex } from "../../uses/pointerIndex.ts";
import type { ClassInfo } from "../classInfo.ts";
import { findParts } from "./parts.ts";
import { type BaseClass, findTypedTables, namesOfTypes, type TypedTable } from "./rtti.ts";

const POINTER = 8n;
/** `Square::`vftable'{for `Shape'}`. */
const TABLE = /^(.*)::`vftable'(?:\{for `(.*)'\})?$/s;

/** Finds the classes with virtual functions of the compiler of Microsoft, from its RTTI and from the symbols of their tables. Most files of Windows have no RTTI. */
export function readMicrosoftClasses(image: Image, memory: Memory, pointers: PointerIndex, functions: Functions, code: Code): ClassInfo[] {
  const symbols = image.symbols.flatMap(({ name, sourceName, address: table }) => {
    const [, scope, part = null] = (name.startsWith("??_7") && TABLE.exec(sourceName)) || [];
    return scope === undefined ? [] : [{ table, name: scope, part }];
  });
  const typed = classesOfTypes(findTypedTables(image, memory, pointers), memory, new Map(symbols.map(({ table, part }) => [table, part])));
  if (typed.length + symbols.length === 0) return [];
  const places = new Set(image.symbols.map(({ address }) => address));
  // When the compiler knows the class of an object, it can read a function from the middle of the table. Only what takes the address says that another thing starts.
  const hasAddress = (at: Address) => {
    const offset = memory.offsetOf(at)!;
    return !pointers.to(offset, offset + 1).next().done || functions.referencesTo(offset, offset + 1).some(({ from }) => {
      const [instruction] = code.block(from);
      return instruction!.memory !== at || instruction!.operation.kind === "address" || instruction!.writesMemory;
    });
  };
  // Before the next table with RTTI there is a pointer to its locator, which is not a function.
  const read = (table: Address) => {
    const virtual: Address[] = [];
    for (let at = table; ; at = address(at + POINTER)) {
      const to = memory.readPointer(at);
      if (to === null || !functions.has(to) || (at !== table && (places.has(at) || hasAddress(at)))) break;
      virtual.push(to);
    }
    return { table, virtual, imported: virtual.map(() => null) };
  };
  const known = new Set(typed.map(({ table }) => table));
  return [
    ...typed.map(({ table, ...about }) => ({ ...about, ...(table === null ? { table, virtual: [], imported: [] } : read(table)) })),
    ...symbols.filter(({ table }) => !known.has(table)).map(({ table, ...about }) => ({ ...about, abi: "microsoft" as const, typeInfo: null, offset: null, bases: null, base: null, ...read(table) })),
  ];
}

/** The classes that have RTTI. `parts`: what the symbols of the tables say, which counts more. */
function classesOfTypes(tables: readonly TypedTable[], memory: Memory, parts: ReadonlyMap<Address, string | null>): Omit<ClassInfo, "virtual" | "imported">[] {
  const hierarchies = new Map<Address, BaseClass>();
  const add = (entry: BaseClass) => {
    if (hierarchies.has(entry.type)) return;
    hierarchies.set(entry.type, entry);
    entry.bases.forEach(add);
  };
  for (const { hierarchy } of tables) if (hierarchy) add(hierarchy);
  const names = namesOfTypes(new Set([...tables.map(({ type }) => type), ...hierarchies.keys()]), memory);
  const describe = (type: Address, entry: BaseClass | null) => {
    // `entry` can be a part of another class, and then the places count from the start of that one.
    const base = entry?.bases.find(({ offset, virtualBase }) => offset === entry.offset && virtualBase === entry.virtualBase)?.type ?? null;
    return { name: names.get(type)!, abi: "microsoft", typeInfo: type, bases: entry && entry.bases.map(({ type }) => names.get(type) ?? "?"), base } as const;
  };
  const byType = Map.groupBy(tables.filter(({ type }) => names.has(type)), ({ type }) => type);
  const withTables = [...byType.values()].flatMap((all) => {
    const hierarchy = all.find((each) => each.hierarchy)?.hierarchy ?? null;
    const found = hierarchy && findParts(hierarchy, new Set(all.map(({ offset }) => offset)));
    const about = describe(all[0]!.type, hierarchy);
    return all.map(({ table, offset }) => {
      const part = found?.get(offset) ?? null;
      return { ...about, table, offset, part: parts.has(table) ? parts.get(table)! : part && (names.get(part) ?? null) };
    });
  });
  const others = [...hierarchies.values()].filter(({ type }) => !byType.has(type) && names.has(type));
  return [...withTables, ...others.map((entry) => ({ ...describe(entry.type, entry), table: null, offset: 0, part: null }))];
}
