import type { EnumType } from "../../loaders/index.ts";

/** The name of a value, or the names of the options that make it, as in `MEM_COMMIT | MEM_RESERVE`. null: the enum does not say all of it. */
export function enumText({ values }: EnumType, value: bigint, bits: number): string | null {
  const wanted = BigInt.asUintN(bits, value);
  const all = values.map((entry) => ({ name: entry.name, value: BigInt.asUintN(bits, entry.value) }));
  const exact = all.find((entry) => entry.value === wanted);
  if (exact) return exact.name;
  let left = wanted;
  const names: string[] = [];
  for (const group of groupsOf(all.map((entry) => entry.value))) {
    const part = wanted & group;
    if (part === 0n) continue;
    const name = all.find((entry) => entry.value === part)?.name;
    if (!name) return null;
    names.push(name);
    left &= ~group;
  }
  return left === 0n && names.length > 0 ? names.join(" | ") : null;
}

/**
 * The bits that belong together. In 1, 2, 3, 0x10 and 0x20, the first three are one choice, because 3 uses the bits of the others, so 0x13 is 3 and 0x10.
 * In 1, 2, 3, 4 and 5 there is only one choice, and 6 is none of them.
 */
function groupsOf(values: readonly bigint[]): bigint[] {
  const singles = [...new Set(values)].filter((value) => countBits(value) === 1);
  let groups: bigint[] = [];
  for (const value of values) {
    // One such as FILE_ALL_ACCESS only joins options that have their own names.
    if (value === 0n || (countBits(value) > 2 && singles.filter((single) => (single & value) !== 0n).length > 2)) continue;
    const joined = groups.filter((group) => (group & value) !== 0n).reduce((all, group) => all | group, value);
    groups = [...groups.filter((group) => (group & value) === 0n), joined];
  }
  return groups;
}

function countBits(value: bigint): number {
  let count = 0;
  for (let left = value; left !== 0n; left &= left - 1n) count++;
  return count;
}
