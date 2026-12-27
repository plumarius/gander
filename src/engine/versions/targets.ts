import type { Address } from "../../shared/index.ts";
import { readString } from "../listing/reference.ts";
import type { OpenImage } from "../openImage.ts";
import { type CodeShape, contentOf, type OuterReference } from "./codeShape.ts";
import { FeatureFlags } from "./featureFlags.ts";
import type { Matches } from "./matchVersions.ts";

/** Knows when something of the old version is another thing in the new one. */
export class Targets {
  private readonly taken: ReadonlySet<Address>;
  private readonly keys: ReadonlySet<string>;
  readonly flagsBefore: FeatureFlags;
  readonly flagsNow: FeatureFlags;

  constructor(private readonly old: OpenImage, private readonly next: OpenImage, private readonly matches: Matches) {
    this.taken = new Set([...Array.from(matches.functions.values(), ({ to }) => to), ...matches.data.values()]);
    this.keys = new Set(Array.from(matches.next.values(), ({ key }) => key));
    [this.flagsBefore, this.flagsNow] = [new FeatureFlags(old.image), new FeatureFlags(next.image)];
  }

  /** Surely another one. When nothing says which one it was, it is the same. */
  isOther(before: Address, after: Address): boolean {
    // The code that reads one flag is equal to the code that reads another one.
    const [flag, flagNow] = [this.flagsBefore.at(before), this.flagsNow.at(after)];
    if (flag !== undefined && flagNow !== undefined) return flag !== flagNow;
    const [text, now] = [contentOf(this.old, before), contentOf(this.next, after)];
    if (text !== "" || now !== "") return text !== now;
    const [name, short] = [this.old.names.at(before), readString(this.old, before, 2)];
    if ((name !== null && name === this.next.names.at(after)) || (short !== null && short === readString(this.next, after, 2))) return false;
    const { functions, data, isContradicted, old, next } = this.matches;
    const [from, to] = [this.old.functions.realStart(before), this.next.functions.realStart(after)];
    const expected = functions.get(from)?.to ?? data.get(from);
    if (expected !== undefined) return expected !== to;
    if (this.taken.has(to) || isContradicted(from, to)) return true;
    const [one, other] = [old.get(from), next.get(to)];
    return one !== undefined && other !== undefined && one.key !== other.key && this.keys.has(one.key); // the old one is still there
  }

  /** Where the same instruction uses another function or other data. `places`: the instruction of the new one for each of the old one, or -1. */
  moved(one: CodeShape, other: CodeShape, places: Int32Array): OuterReference[] {
    const used = new Map(other.references.map(({ index, to }) => [index, to]));
    return one.references.filter(({ index, to }) => {
      const now = used.get(places[index]!);
      return now !== undefined && this.isOther(to, now);
    });
  }
}
