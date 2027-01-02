import type { FuzzPlace, RecordedBlock } from "../../debugger/index.ts";
import type { Address } from "../../shared/index.ts";
import { type Argument, type FuzzArgument, withZero } from "../emulation/argument.ts";
import { Emulation } from "../emulation/emulation.ts";
import type { EmulationStop } from "../emulation/stop.ts";
import { describeEmulation } from "../emulation/report.ts";
import type { OpenImage } from "../openImage.ts";
import { findRan, Ran } from "../recording/ran.ts";
import { FuzzJob, type FuzzSetting } from "./fuzzJob.ts";

export interface FuzzOptions extends FuzzSetting {
  seconds: number;
  /** How many emulators run at the same time. */
  jobs: number;
  /** Inputs to start from. */
  seeds: readonly Uint8Array[];
  /** Gets each input that runs new code or stops the function, as soon as there is one. */
  onInput?: (input: Uint8Array) => void | Promise<void>;
  /** The first random number. */
  random?: number;
}

/** Inputs that stop the function in the same way at the same place. */
export interface FoundPlace {
  /** What `describeEmulation` says about the shortest one. */
  stopped: string;
  where: string | null;
  /** Such as `read`. With `where`, no other place has the same. */
  how: string;
  inputs: number;
  shortest: Uint8Array;
  /** The function cannot go on, because something is not here: another library, the system, or enough memory. */
  isUnfinished: boolean;
  /** What the libc of gander did in another way than a real one could, which can be the reason. */
  notes: string[];
}

export interface FuzzResult {
  places: FoundPlace[];
  /** How many places are not in `places`, because there are too many. */
  notSeen: number;
  runs: number;
  /** How many inputs run code that others do not. */
  inputs: number;
  /** Of the functions that some input got to, in the program and in each library that ran. */
  blocks: { file: string; ran: number; all: number }[];
  /** What should run before the function, and could not. */
  constructors: string[];
}

/** The emulators give each other what they find so often. */
const TURN = 500;
/** An input can have twice the size of the largest one of the user. */
const SHORTEST_LIMIT = 4096, LONGEST_LIMIT = 2 ** 20;
/** More places are often one bug that writes everywhere. */
const MAX_PLACES = 100;
/** What the input can do there: it says what runs, it changes other memory, or the program found that something wrote over its memory. */
const DANGERS = ["execute", "write", "free", "import"];
/** To run one input again. */
const SECONDS = 10;
/** The functions that a program calls when it finds something wrong itself. */
const ENDS_ITSELF = new Set(["abort", "raise", "__assert_fail", "__stack_chk_fail", "__chk_fail", "__fortify_fail", "_ZSt9terminatev", "terminate", "_invalid_parameter_noinfo_noreturn", "_invoke_watson", "RaiseFailFastException", "__fastfail"]);
/** The ones that it calls when all is well. */
const ENDS_WELL = new Set(["exit", "_exit", "_Exit", "quick_exit", "ExitProcess"]);
/** The function cannot go on in the emulator, and on a real system it could. */
const UNFINISHED: ReadonlySet<EmulationStop["kind"]> = new Set(["systemCall", "notSupported", "outOfMemory"]);

/** Runs a function with many inputs, and tells which ones it cannot take. */
export async function fuzz(open: OpenImage, start: Address, given: readonly FuzzArgument[], { seconds, jobs: count, seeds, onInput, random = 0, ...options }: FuzzOptions): Promise<FuzzResult | { problem: string }> {
  const longest = Math.min(LONGEST_LIMIT, Math.max(SHORTEST_LIMIT, ...seeds.map((seed) => 2 * seed.length)));
  const started = await Promise.all(Array.from({ length: count }, (_, i) => FuzzJob.start(open, start, given, options, longest, random + i)));
  const jobs = started.filter((job) => job instanceof FuzzJob);
  try {
    const failed = started.find((job): job is { problem: string } => "problem" in job);
    if (failed) return failed;
    const known = new Set<string>();
    const end = performance.now() + seconds * 1000;
    await Promise.all(jobs.map(async (job) => {
      job.addSeeds([...seeds, new Uint8Array()]);
      for (let left = seconds * 1000; left > 0; left = end - performance.now()) {
        const { found, stops } = await job.run(Math.ceil(Math.min(TURN, left)));
        for (const input of stops) await onInput?.(input);
        for (const input of found) {
          const text = input.toHex();
          if (known.has(text)) continue;
          known.add(text);
          for (const other of jobs) if (other !== job) other.addSeeds([input]);
          await onInput?.(input);
        }
      }
    }));
    const found = merge((await Promise.all(jobs.map((job) => job.found()))).flat());
    const described = await inTurns(found.slice(0, MAX_PLACES), count, (place) => describe(open, start, given, options, place));
    const reached = Map.groupBy((await Promise.all(jobs.map((job) => job.reached()))).flat(), ({ open }) => open);
    return {
      places: mergeDescribed(described.filter((place) => place !== null)), notSeen: Math.max(0, found.length - MAX_PLACES), runs: jobs.reduce((sum, { runs }) => sum + runs, 0), inputs: known.size, constructors: jobs[0]!.failedConstructors(open),
      blocks: jobs[0]!.files.filter((file) => reached.has(file.open)).map((file) => ({ file: file.name, ...countBlocks(file.open, reached.get(file.open)!) })),
    };
  } finally {
    for (const job of jobs) job.close();
  }
}

/** The same places in different emulators are one. The worst ones go first, and then the ones with more inputs. */
function merge(found: readonly FuzzPlace[]): FuzzPlace[] {
  const merged = new Map<string, FuzzPlace>();
  for (const place of found) {
    const key = `${place.reason} ${place.at}`;
    const other = merged.get(key);
    const shortest = !other || place.shortest.length < other.shortest.length ? place : other;
    merged.set(key, { ...shortest, count: place.count + (other?.count ?? 0) });
  }
  return [...merged.values()].sort((a, b) => dangerOf(a.reason) - dangerOf(b.reason) || b.count - a.count);
}

/** Two places of the fuzzer can be one for `emulate`, which knows more, such as where the memory ended. */
function mergeDescribed(places: readonly FoundPlace[]): FoundPlace[] {
  const merged = new Map<string, FoundPlace>();
  for (const place of places) {
    const key = `${place.how} ${place.where}`;
    const other = merged.get(key);
    const shortest = !other || place.shortest.length < other.shortest.length ? place : other;
    merged.set(key, { ...shortest, inputs: place.inputs + (other?.inputs ?? 0) });
  }
  return [...merged.values()].sort((a, b) => dangerOf(a.how) - dangerOf(b.how) || b.inputs - a.inputs);
}

/** The worst ones have the lowest number. */
export const dangerOf = (how: string): number => (DANGERS.includes(how) ? DANGERS.indexOf(how) : DANGERS.length);

/** Runs the shortest input of a place alone, which also shows that it stops there again. null: it ends well. */
async function describe(open: OpenImage, start: Address, given: readonly FuzzArgument[], { inputFile, disk = new Map(), ...options }: FuzzSetting, { count, shortest }: FuzzPlace): Promise<FoundPlace | null> {
  const files = inputFile === undefined ? disk : new Map([...disk, [inputFile, shortest]]);
  const emulation = await Emulation.start(open, start, withInput(given, shortest), { ...options, disk: files });
  if ("problem" in emulation) return null;
  try {
    await emulation.run(SECONDS);
    const { stop } = emulation;
    const name = stop.kind === "import" && stop.how === "call" ? stop.import.sourceName : null;
    if (stop.kind === "returned" || stop.kind === "threw" || (name !== null && ENDS_WELL.has(name))) return null;
    const { stopped, where, notes } = await describeEmulation(open, start, emulation);
    const isUnfinished = stop.kind === "import" ? !ENDS_ITSELF.has(name ?? "") : UNFINISHED.has(stop.kind);
    return { stopped: stop.kind === "interrupted" ? `it does not end in ${SECONDS} seconds` : stopped, where, how: stop.kind === "badAccess" ? stop.how : stop.kind, inputs: count, shortest, isUnfinished, notes };
  } finally {
    emulation.target.close();
  }
}

/** The arguments that `emulate` needs to do the same as the fuzzer with one input. */
export const withInput = (given: readonly FuzzArgument[], input: Uint8Array): Argument[] => given.map((argument) => {
  if (argument.kind === "size") return { kind: "integer", value: BigInt(input.length) };
  return argument.kind === "input" ? { kind: "memory", bytes: argument.isText ? withZero(input) : input } : argument;
});

function countBlocks(open: OpenImage, ranges: readonly { start: Address; end: Address }[]): { ran: number; all: number } {
  const blocks = findRan(open, [new Ran(open.image.mappings, blocksOf(open, ranges))]).flatMap(({ blocks }) => blocks);
  return { ran: blocks.filter(({ times }) => times[0]! > 0).length, all: blocks.length };
}

/** With the places in the file, as a recording has them. */
function blocksOf({ image }: OpenImage, ranges: readonly { start: Address; end: Address }[]): RecordedBlock[] {
  return ranges.flatMap(({ start, end }) => {
    const mapping = image.mappings.find(({ address, size }) => start >= address && start < address + size);
    return mapping?.source ? [{ offset: Number(mapping.source.offset + start - mapping.address), size: Number(end - start), times: 1 }] : [];
  });
}

/** Does something with each one, and with only some of them at the same time. */
async function inTurns<T, R>(all: readonly T[], most: number, work: (one: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  const next = all.entries();
  await Promise.all(Array.from({ length: most }, async () => {
    for (const [i, one] of next) results[i] = await work(one);
  }));
  return results;
}
