import type { EnumType } from "../../loaders/index.ts";

/** The name of a value, or the names of the options that make it, as in `MEM_COMMIT | MEM_RESERVE`. null: the enum does not say all of it. */
export function enumText({ values }: EnumType, value: bigint, bits: number): string | null {
  const wanted = BigInt.asUintN(bits, value);
  const all = values.map((entry) => ({ name: entry.name, value: BigInt.asUintN(bits, entry.value) }));
  const exact = all.find((entry) => entry.value === wanted);
  if (exact) return exact.name;
  const { groups, summaries } = readOptions(all.map((entry) => entry.value));
  let left = wanted;
  const names: string[] = [];
  // As in KEY_READ | KEY_WOW64_64KEY. It has to agree with every choice that it has.
  const fitting = summaries.filter((value) => (value & ~wanted) === 0n && groups.every((group) => (value & group) === 0n || (value & group) === (wanted & group)));
  for (let best = widest(fitting, left); countBits(best & left) > 1; best = widest(fitting, left)) {
    const name = all.find((entry) => entry.value === best)?.name;
    if (!name) return null;
    names.push(name);
    left &= ~best;
  }
  for (const group of groups) {
    const part = wanted & group;
    if ((part & left) === 0n) continue;
    const name = all.find((entry) => entry.value === part)?.name;
    if (!name) return null;
    names.push(name);
    left &= ~group;
  }
  return left === 0n && names.length > 0 ? names.join(" | ") : null;
}

/** The value with the most of these bits. */
const widest = (values: readonly bigint[], bits: bigint) => values.reduce((most, value) => (countBits(value & bits) > countBits(most & bits) ? value : most), 0n);

/**
 * The bits that belong together. In 1, 2, 3, 0x10 and 0x20, the first three are one choice, because 3 uses the bits of the others, so 0x13 is 3 and 0x10.
 * In 1, 2, 3, 4 and 5 there is only one choice, and 6 is none of them. In 0, 1 and 2 there is one too: nothing says that they are options.
 */
function readOptions(values: readonly bigint[]): { groups: bigint[]; summaries: bigint[] } {
  const known = new Set(values);
  const singles = [...known].filter((value) => countBits(value) === 1);
  const isList = values.length > 0 && values.every((value) => value <= 2n);
  // As 1, 2, 3, 4 or 0x10, 0x20, 0x30, 0x40.
  const lists = singles.flatMap((step) => {
    let end = step;
    while (known.has(end)) end += step;
    return isList || end > step * 3n ? [joinedBits(step, end)] : [];
  });
  let groups: bigint[] = [];
  const summaries: bigint[] = [];
  for (const value of [...new Set([...values, ...lists])]) {
    if (value === 0n) continue;
    if (!lists.includes(value) && isSummary(value, singles)) {
      summaries.push(value);
      continue;
    }
    const joined = groups.filter((group) => (group & value) !== 0n).reduce((all, group) => all | group, value);
    groups = [...groups.filter((group) => (group & value) === 0n), joined];
  }
  return { groups: groups.sort((a, b) => (a < b ? -1 : 1)), summaries };
}

/** One such as FILE_ALL_ACCESS only joins options that have their own names. The bits of a choice are next to each other, so two options and a bit far from them are a summary too. */
function isSummary(value: bigint, singles: readonly bigint[]): boolean {
  const inside = singles.filter((single) => (single & value) !== 0n).length;
  const hasGap = ((value + (value & -value)) & value) !== 0n;
  return countBits(value) > 2 && (inside > 2 || (inside === 2 && hasGap));
}

/** The bits of `step`, twice `step` and so on, before `end`. */
function joinedBits(step: bigint, end: bigint): bigint {
  let all = 0n;
  for (let value = step; value < end; value += step) all |= value;
  return all;
}

function countBits(value: bigint): number {
  let count = 0;
  for (let left = value; left !== 0n; left &= left - 1n) count++;
  return count;
}
