import type { Address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";
import { CallerIndex, Callers, type Step } from "./callers.ts";
import { ComputedCalls } from "./computedCalls.ts";
import { INPUTS } from "./inputs.ts";

/** How data can get from a source to a function: one function calls both, or calls what calls them. */
export interface Route {
  /** What brings the data. "outside": the code that uses this image calls the first function, because it is exported or the entry point. */
  from: { kind: "import" | "function"; name: string } | { kind: "outside" };
  /** The function that reaches both. */
  meeting: Address;
  /** The calls from there to the source. It is empty for "outside", and when the source itself reaches the target. */
  toSource: readonly Step[];
  /** The calls from there to the function. It is empty when it is the same one. */
  toTarget: readonly Step[];
}

export interface Routes {
  /** The shortest one from each source, and the shortest ones first. */
  routes: readonly Route[];
  /** Where the callers end because only a pointer in the data has the function, and no known call uses it. */
  pointers: readonly Address[];
  /** Where the callers end, when gander knows no way in which code from outside gets to the function. */
  uncalled: readonly { start: Address; toTarget: readonly Step[] }[];
}

/**
 * The ways to a function from what brings data from outside, or from the function `source`. It follows the calls and not
 * the data, so a route does not prove that the data arrives.
 */
export function findRoutes(open: OpenImage, target: Address, source: Address | null): Routes {
  const { image, functions, names } = open;
  const index = new CallerIndex(open, new ComputedCalls(open));
  const callers = new Callers(index, target);
  const sources = source !== null ? [source] : image.imports.flatMap((imported) => (INPUTS.has(imported.name) ? names.placesOf(imported).slice(0, 1) : []));
  const found = [...new Set(sources)].flatMap((at) => {
    const imported = functions.importAt(at) ?? functions.importInSlot(at);
    return routeFrom(new Callers(index, at, callers), callers, imported ? { kind: "import", name: imported.sourceName } : { kind: "function", name: names.ofFunction(at) });
  });
  const outside = source === null ? routeFromOutside(open, callers) : [];
  found.push(...outside);
  found.sort((a, b) => a.cost - b.cost);
  const uncalled = source !== null || outside.length > 0 || callers.pointers.length > 0 ? [] : callers.uncalled.map((start) => ({ start, toTarget: callers.wayFrom(start) }));
  return { routes: found.map(({ route }) => route), pointers: callers.pointers, uncalled };
}

interface RouteWithCost { cost: number; route: Route }

/** The function that is closest to both, or nothing when no function reaches both. */
function routeFrom(source: Callers, target: Callers, from: Route["from"]): RouteWithCost[] {
  let best: { cost: number; meeting: Address } | null = null;
  for (const meeting of source.functions) {
    const toTarget = target.costOf(meeting);
    if (toTarget === null) continue;
    const cost = toTarget + source.costOf(meeting)!;
    if (!best || cost < best.cost) best = { cost, meeting };
  }
  return best ? [{ cost: best.cost, route: { from, meeting: best.meeting, toSource: source.wayFrom(best.meeting), toTarget: target.wayFrom(best.meeting) } }] : [];
}

function routeFromOutside({ image, functions }: OpenImage, target: Callers): RouteWithCost[] {
  const exported = image.symbols.filter(({ table, kind, binding }) => table === "dynamic" && kind === "function" && binding !== "local").map(({ address }) => address);
  let best: { cost: number; meeting: Address } | null = null;
  for (const start of [...exported, ...(image.entry === null ? [] : [image.entry])]) {
    const cost = functions.has(start) ? target.costOf(start) : null;
    if (cost !== null && (!best || cost < best.cost)) best = { cost, meeting: start };
  }
  return best ? [{ cost: best.cost, route: { from: { kind: "outside" }, meeting: best.meeting, toSource: [], toTarget: target.wayFrom(best.meeting) } }] : [];
}
