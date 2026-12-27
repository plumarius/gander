import type { Address } from "../../shared/index.ts";
import { isIndexed } from "../discovery/numberReference.ts";
import type { OpenImage } from "../openImage.ts";
import type { Place } from "../session/place.ts";
import { canBeOfNext } from "../values/canBeOfNext.ts";

/** Something that refers to a thing: an instruction, or a pointer in the data. */
export interface Use {
  from: Address;
  /** What it refers to, which can be in the middle of the thing. */
  to: Address;
  kind: "code" | "pointer";
}

interface AddressRange { start: Address; size: number }

/**
 * All the uses of what a place shows, in order of address. Only the code that `discover` reached counts,
 * and the jumps inside a function are not uses of it.
 */
export function findUses(open: OpenImage, place: Place): Use[] {
  const { code, memory, functions } = open;
  const found = new Map<Address, Use>();
  for (const { start, size } of rangesOf(open, place)) {
    const offset = memory.offsetOf(start);
    if (offset === null) continue;
    for (const use of functions.referencesTo(offset, offset + size)) {
      const address = code.addressOf(use.from);
      const used = memory.addressOf(use.to);
      if (isIndexed(code, memory, use) && canBeOfNext(open, used)) continue;
      // `list.next = &list` has the list twice, and that it writes there says more.
      if (found.has(address) && code.block(use.from)[0]!.memory !== used) continue;
      found.set(address, { from: address, to: used, kind: "code" });
    }
    for (const { at, to } of open.pointers.to(offset, offset + size)) found.set(at, { from: at, to, kind: "pointer" });
  }
  return [...found.values()].sort((a, b) => (a.from < b.from ? -1 : 1));
}

/** The addresses that count as the thing in a place. The slots and the stubs of a function count too. */
function rangesOf({ functions, variables }: OpenImage, place: Place): AddressRange[] {
  const own = functions.functionInSlot(place.at) ?? (place.kind === "code" ? functions.realStart(place.function) : null);
  const imported = functions.importInSlot(place.at) ?? (place.kind === "code" ? functions.importAt(place.function) : null);
  if (imported) {
    return [...functions.stubsOfImport(imported), ...imported.slots].map((start) => ({ start, size: 1 }));
  }
  const entry = own === null ? null : functions.at(own);
  if (entry?.kind === "code") {
    const reached = [...functions.stubsOf(entry.address), ...functions.slotsOf(entry.address)].map((start) => ({ start, size: 1 }));
    return [...entry.ranges.map(({ address, size }) => ({ start: address, size })), ...reached];
  }
  if (place.kind === "data") return [{ start: place.at, size: place.size }];
  if (place.kind === "value") return [{ start: place.variable, size: variables.at(place.variable)!.size }];
  return [];
}
