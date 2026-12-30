import type { Address } from "../../shared/index.ts";
import type { ClassInfo } from "./classInfo.ts";

/**
 * Names for what has no symbol: the types, the tables, and each virtual function by its place, as in `Shape::virtual_2`.
 * The class is the first one that has the function, because the ones that come from it have it too.
 */
export function namesOfClasses(classes: readonly ClassInfo[]): Map<Address, string> {
  const names = new Map<Address, string>();
  // The functions of a table for another part of the object get another `this`.
  const first = new Map(classes.flatMap((entry) => (entry.typeInfo !== null && entry.offset === 0 ? [[entry.typeInfo, entry]] : [])));
  const owners = new Map<Address, Set<string>>();
  for (const entry of classes) {
    if (entry.typeInfo === null) continue; // the symbol has its name
    const { type, table } = encodedNames(entry);
    names.set(entry.typeInfo, type);
    if (entry.table !== null) names.set(entry.table, table);
    for (const [index, at] of entry.offset === 0 ? entry.virtual.entries() : []) {
      if (at === null) continue;
      let owner = entry;
      const seen = new Set([owner]);
      for (let base = first.get(entry.base!); base?.virtual[index] === at && !seen.has(base); base = first.get(base.base!)) seen.add(owner = base);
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

/** The names that a symbol of the same compiler would have. */
function encodedNames({ abi, name, part }: ClassInfo): { type: string; table: string } {
  switch (abi) {
    case "itanium": return { type: `typeinfo for ${name}`, table: `vtable for ${name}` };
    case "microsoft": return { type: `${name} \`RTTI Type Descriptor'`, table: `${name}::\`vftable'${part === null ? "" : `{for \`${part}'}`}` };
  }
}
