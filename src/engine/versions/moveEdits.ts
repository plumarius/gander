import type { Address } from "../../shared/index.ts";
import { parseTargets, targetsText } from "../corrections/corrections.ts";
import { type AddressEdit, type Edit, subjectOf } from "../edits/editFile.ts";
import type { Edits } from "../edits/edits.ts";
import type { OpenImage } from "../openImage.ts";
import { codePlaceText } from "../uses/describeUse.ts";
import { matchVersions } from "./matchVersions.ts";
import { type NewPlace, NewPlaces } from "./newPlaces.ts";

/** An edit that stays only in the old version, because a wrong place is worse than none. `before`: its place there, such as `parse+0x2e`. */
export interface LeftEdit { edit: AddressEdit; before: string; why: string; candidates: readonly Address[] }

/** `moved`: as they are for the next version. */
export interface MovedEdits { moved: readonly Edit[]; left: readonly LeftEdit[] }

/** Finds the places that some edits of an old version have in the next one. It writes nothing. */
export function moveEdits(edits: readonly Edit[], old: OpenImage, next: OpenImage): MovedEdits {
  const moved: Edit[] = [];
  const left: LeftEdit[] = [];
  const places = new NewPlaces(old, next, matchVersions(old, next));
  const taken = new Set(next.edits.history.map(subjectOf));
  for (const edit of edits) {
    if (edit.kind === "type") {
      moved.push(edit);
      continue;
    }
    const place = placeOfImport(edit, old, next) ?? places.of(edit.address);
    const other = edit.kind === "name" ? next.names.find(edit.value!).find((at) => place.kind === "doubtful" || at !== place.at) : undefined;
    const before = codePlaceText(old, edit.address);
    const value = edit.kind === "targets" ? moveTargets(edit.value!, places) : edit.value;
    if (other !== undefined) left.push({ edit, before, why: "something else has that name now", candidates: [other] });
    else if (place.kind === "doubtful") left.push({ edit, before, why: place.why, candidates: place.candidates });
    else if (edit.kind === "mark" && edit.value === "reviewed" && !place.isEqual && !next.edits.marks.has(place.at)) left.push({ edit, before, why: "the code changed after somebody read it", candidates: [place.at] });
    else if (taken.has(subjectOf({ ...edit, address: place.at }))) left.push({ edit, before, why: `the new version has another ${edit.kind} there, or had one`, candidates: [place.at] });
    else if (value === undefined) left.push({ edit, before, why: "a target has no sure place", candidates: [place.at] });
    else moved.push({ ...edit, address: place.at, value });
  }
  return { moved, left };
}

/** The correction of an import is at its slot. null: the edit is about something else. */
function placeOfImport({ kind, address }: AddressEdit, old: OpenImage, next: OpenImage): NewPlace | null {
  const imported = kind === "returns" ? old.functions.importInSlot(address) : null;
  if (!imported) return null;
  const { from } = imported;
  const named = next.image.imports.filter(({ name }) => name === imported.name);
  // A new version of a library can have the function of another one, as libc has those of libpthread.
  const same = named.find((other) => Bun.deepEquals(other.from, from))
    ?? named.find((other) => from.kind === "named" && other.from.kind === "named" && other.from.library === from.library) ?? named[0];
  const at = same?.slots[0];
  return at === undefined ? { kind: "doubtful", why: `the new version does not import ${imported.sourceName}`, candidates: [] } : { kind: "sure", at, isEqual: true };
}

/** undefined: one of them has no sure place. */
function moveTargets(text: string, places: NewPlaces): string | undefined {
  const targets = parseTargets(text);
  const from = targets.kind === "table" ? [targets.table] : targets.addresses;
  const to = from.flatMap((at) => {
    const place = places.of(at);
    return place.kind === "sure" ? place.at : [];
  });
  if (to.length < from.length) return undefined;
  return targetsText(targets.kind === "table" ? { ...targets, table: to[0]! } : { ...targets, addresses: to });
}

/** The edits that count, in the order in which they were made. */
export const currentEdits = ({ names, comments, marks, corrected, prototypes, types }: Edits): Edit[] =>
  [...corrected, ...[names, comments, marks, prototypes, types].flatMap((each) => [...each.values()] as Edit[])].sort((a, b) => a.id - b.id);
