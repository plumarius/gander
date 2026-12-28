import type { Address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";
import { findStrings } from "../search/strings.ts";
import { alignCode } from "./alignCode.ts";
import { changedData, type DataChange } from "./changedData.ts";
import type { Matches } from "./matchVersions.ts";
import type { OtherText } from "./onlyText.ts";
import { pairLines } from "./pairLines.ts";
import { textWithoutBuild } from "./sourceLines.ts";
import { Targets } from "./targets.ts";
import { type WhatChanged, whatChanged } from "./whatChanged.ts";

/** `same`: how many instructions are, of the `count` of the old one, and `added` are new. `isSure`: the two are the same function. `flags`: feature flags that the old code does not look at. */
export interface ChangedFunction { kind: "function"; from: Address; to: Address; same: number; count: number; added: number; isSure: boolean; flags: readonly string[]; what: WhatChanged }

/** Functions where only the same text is another one. */
export interface OtherTextChange { kind: "functions"; from: null; to: null; text: OtherText; pairs: readonly { from: Address; to: Address }[] }

/** Something that is not the same in two versions of a file. */
export type VersionChange =
  | ChangedFunction
  | OtherTextChange
  | DataChange
  | { kind: "function"; from: Address; to: null }
  | { kind: "function"; from: null; to: Address; /** The feature flags that it looks at. */ flags: readonly string[] }
  | { kind: "string"; from: Address; to: null; text: string }
  | { kind: "string"; from: null; to: Address; text: string };

/** What changed: first the functions, and then the data and the strings. What only moved is the same. */
export function compareVersions(old: OpenImage, next: OpenImage, matches: Matches): VersionChange[] {
  const targets = new Targets(old, next, matches);
  const { flagsBefore, flagsNow } = targets;
  const changed = [...matches.functions].flatMap(([from, { to, why }]): ChangedFunction[] => {
    const [one, other] = [matches.old.get(from)!, matches.next.get(to)!];
    if (one.key === other.key && targets.moved(one, other, alignCode(one, other)).length === 0) return [];
    const lines = pairLines(old, next, targets, from, to, one, other);
    const { places, changed, inMovedBlock, slots } = lines;
    const same = places.reduce((sum, place, index) => (place >= 0 && !changed.has(index) ? sum + 1 : sum), 0);
    const [count, added] = [places.length, other.positions.length - same];
    const isSame = same === count && added === 0 && inMovedBlock.size === 0 && [...slots].every(([slot, now]) => slot === now);
    const flags = flagsBefore.areKnown ? [...flagsNow.usedBy(to, other).difference(flagsBefore.usedBy(from, one))] : [];
    return isSame ? [] : [{ kind: "function", from, to, same, count, added, isSure: why !== "alike" && why !== "facts", flags, what: whatChanged(old, next, one, other, lines) }];
  });
  const { alone, alike } = joinAlike(changed);
  // Of those that only the facts pair there are many, and the compiler changed most of their code.
  const isLast = ({ from, flags }: ChangedFunction) => matches.functions.get(from)!.why === "facts" && flags.length === 0;
  const taken = new Set([...matches.functions.values()].map(({ to }) => to));
  const [gone, added] = withoutEqual([...matches.old].filter(([at]) => !matches.functions.has(at)), [...matches.next].filter(([at]) => !taken.has(at)), ([, { key }]) => key);
  const [goneTexts, addedTexts] = withoutEqual(findStrings(old, ""), findStrings(next, ""), ({ text }) => textWithoutBuild(text));
  return [
    ...inOrder(alone.filter((change) => !isLast(change))),
    ...inOrder(alone.filter(isLast)),
    ...alike,
    ...gone.map(([from]): VersionChange => ({ kind: "function", from, to: null })),
    ...added.map(([to, shape]) => ({ kind: "function" as const, from: null, to, flags: [...flagsNow.usedBy(to, shape)] })).toSorted((a, b) => Number(b.flags.length > 0) - Number(a.flags.length > 0)),
    ...changedData(old, next, matches, targets),
    ...goneTexts.map(({ address, text }): VersionChange => ({ kind: "string", from: address, to: null, text })),
    ...addedTexts.map(({ address, text }): VersionChange => ({ kind: "string", from: null, to: address, text })),
  ];
}

/** A field that moved in the struct changes all the functions that use it, and a new version text those that write it. */
const MANY = 3;

/** One change for all the functions where only the same text is another one. They would hide the others. */
function joinAlike(changed: readonly ChangedFunction[]): { alone: ChangedFunction[]; alike: OtherTextChange[] } {
  const groups = Map.groupBy(changed, ({ what: { text } }) => (text === null ? "" : JSON.stringify(text)));
  const isAlone = ({ length }: { length: number }, key: string) => key === "" || length < MANY;
  return {
    alone: [...groups].flatMap(([key, all]) => (isAlone(all, key) ? all : [])),
    alike: [...groups].flatMap(([key, all]) => (isAlone(all, key) ? [] : [{ kind: "functions", from: null, to: null, text: all[0]!.what.text!, pairs: all.map(({ from, to }) => ({ from, to })) }])),
  };
}

/** First those with a new feature flag, which chooses between the old code and the new one, and of these the flags that few functions have: one that many have is a bigger change and not one fix. Then those with a new comparison, which is what most fixes of a bug add. Last those where only the fields moved, as in many other functions. */
function inOrder(changed: readonly ChangedFunction[]): ChangedFunction[] {
  const uses = new Map<string, number>();
  const keyOf = ({ from, to }: { from: number; to: number }) => `${from} ${to}`;
  for (const { what } of changed) for (const each of what.offsets ?? []) uses.set(keyOf(each), (uses.get(keyOf(each)) ?? 0) + 1);
  const byFlag = Map.groupBy(changed.flatMap(({ flags }) => flags), (flag) => flag);
  const flags = [...byFlag.keys()].toSorted((a, b) => byFlag.get(a)!.length - byFlag.get(b)!.length || (a < b ? -1 : 1));
  const placeOf = ({ flags: own, what: { checks, offsets } }: ChangedFunction) => {
    if (own.length > 0) return Math.min(...own.map((flag) => flags.indexOf(flag)));
    return flags.length + (checks.length > 0 ? 0 : offsets?.every((each) => uses.get(keyOf(each))! >= MANY) ? 2 : 1);
  };
  return changed.toSorted((a, b) => placeOf(a) - placeOf(b) || (a.from < b.from ? -1 : 1));
}

/** What only one of the two has. Of several with the same key, it cannot say which ones, so it gives the last ones. */
function withoutEqual<T>(one: readonly T[], other: readonly T[], keyOf: (each: T) => string): [T[], T[]] {
  const without = (all: readonly T[], those: readonly T[]) => {
    const left = new Map<string, number>();
    for (const each of those) left.set(keyOf(each), (left.get(keyOf(each)) ?? 0) + 1);
    return all.filter((each) => {
      const count = left.get(keyOf(each)) ?? 0;
      left.set(keyOf(each), count - 1);
      return count <= 0;
    });
  };
  return [without(one, other), without(other, one)];
}
