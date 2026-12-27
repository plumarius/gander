import { openDecoder } from "../../../src/decoder/index.ts";
import { analyzeImage, type OpenImage } from "../../../src/engine/index.ts";
import { CoreDump, type Image, loadImage, readDebugInfo } from "../../../src/loaders/index.ts";
import type { Address } from "../../../src/shared/index.ts";
import { hide } from "./hide.ts";

/** How many of the real functions gander finds. A part such as `parse.cold` has a symbol of its own, so it counts as one. */
export interface Found {
  found: number;
  /** Starts that gander puts in the middle of a real function. */
  wrong: number;
  /** The bytes of `code` that gander does not reach. */
  missed: number;
  /** The bytes that gander reaches only without the rest of the file, such as data that it takes for code. */
  extra: number;
}

export type Measure =
  | {
    kind: "analyzed";
    /** With all that the file says. */
    functions: number; switches: number; computedJumps: number;
    /** Places that the code reaches and that are not instructions. */
    invalid: number;
    /** null: it is an object, which is nothing without its symbols. */
    hidden: {
      /** 0: the file has no symbols to compare with. */
      real: number;
      /** The bytes that gander reaches with all that the file says, without the code that only runs after an exception: nothing goes there without the tables of exceptions. */
      code: number;
      stripped: Found; withoutUnwind: Found;
    } | null;
  }
  | { kind: "skipped" };

export async function measure(path: string): Promise<Measure> {
  const bytes = await Bun.file(path).bytes();
  if (CoreDump.isCore(bytes)) return { kind: "skipped" };
  const loaded = loadImage(bytes);
  if (loaded.kind === "unsupported") return { kind: "skipped" };
  const { image } = loaded;
  const decoder = await openDecoder();
  const debug = await readDebugInfo(image, loaded.bytes);
  const opened = analyzeImage(decoder, image, debug, loaded.bytes);
  const { functions } = opened;
  const code = [...functions].filter((entry) => entry.kind === "code");
  const count = (what: "switches" | "computedJumps" | "invalid") => code.reduce((total, entry) => total + entry[what].length, 0);

  const isCode = (at: Address) => image.mappings.some(({ address, size, source, permissions }) => permissions.execute && source && at >= address && at < address + size);
  const symbols = image.symbols.filter(({ address }) => isCode(address));
  const real = new Map(symbols.filter(({ kind, table, size }) => kind === "function" && table === "static" && size > 0n).map(({ address, size }) => [address, size]));
  const named = new Set(symbols.map(({ address }) => address)); // assembly has more names inside a function

  const all = { kind: "analyzed", functions: functions.count, switches: count("switches"), computedJumps: count("computedJumps"), invalid: count("invalid") } as const;
  if (image.type === "object") return { ...all, hidden: null };

  const reached = reachedBy(opened);
  const parts = new Set(code.flatMap((entry) => entry.parts.map(({ address }) => address)));
  // The file says where each part starts, also of those that only an exception gets to.
  const withoutExceptions = analyzeImage(decoder, {
    ...image, guardedCode: [], functionHints: image.functionHints.filter(({ address }) => !parts.has(address)), codeExtents: image.codeExtents.filter(({ start }) => !parts.has(start)),
    symbols: image.symbols.filter(({ address }) => !parts.has(address)),
  }, debug, loaded.bytes);
  const expected = reachedBy(withoutExceptions);

  const find = async (unwind: boolean): Promise<Found> => {
    const hidden = hide(bytes, unwind);
    const loaded = loadImage(hidden);
    if (loaded.kind === "unsupported") throw new Error(loaded.reason);
    const image: Image = { ...loaded.image, debugSections: [] };
    const opened = analyzeImage(decoder, image, await readDebugInfo(image, hidden), hidden);
    const found = reachedBy(opened);
    const starts = [...opened.functions].flatMap((entry) => [entry.address, ...(entry.kind === "code" ? entry.parts.map(({ address }) => address) : [])]);
    return { found: starts.filter((at) => real.has(at)).length, wrong: starts.filter((at) => !named.has(at) && isInside(at)).length, missed: countOnlyIn(expected, found), extra: countOnlyIn(found, reached) };
  };
  const sorted = [...real].sort(([a], [b]) => (a < b ? -1 : 1));
  const isInside = (at: Address) => {
    const last = sorted.findLast(([start]) => start < at);
    return last !== undefined && at < last[0] + last[1];
  };
  return { ...all, hidden: { real: real.size, code: expected.reduce((sum, byte) => sum + byte, 0), stripped: await find(false), withoutUnwind: await find(true) } };
}

/** A 1 for each byte of the code that the functions have. */
function reachedBy({ code, functions }: OpenImage): Uint8Array {
  const reached = new Uint8Array(code.size);
  const { ranges, stubs } = functions.result!;
  for (let i = 0; i < ranges.length; i += 2) reached.fill(1, ranges[i], ranges[i + 1]);
  for (const position of stubs) {
    const stub = functions.at(code.addressOf(position));
    if (stub?.kind === "stub") reached.fill(1, position, position + stub.size);
  }
  return reached;
}

const countOnlyIn = (one: Uint8Array, other: Uint8Array) => one.reduce((sum, byte, i) => sum + (byte > other[i]! ? 1 : 0), 0);
