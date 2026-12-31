import type { DebugFunction, Image, UnwindInfo } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Code } from "../code/code.ts";
import type { Memory } from "../memory.ts";
import { behavesLikeFunction, continuesFunction, goesToFunction, isWholeFunction } from "./behavior.ts";
import { findNext, isInRanges, sortAddresses } from "./closest.ts";
import type { Corrections } from "../corrections/corrections.ts";
import { Endless } from "./endless.ts";
import { Extents } from "./extents.ts";
import { findPointers } from "./findPointers.ts";
import { findGaps, functionsIn, hasNoPadding } from "./gaps.ts";
import { Jumps } from "./jumps.ts";
import { Parts } from "./parts.ts";
import { type Reference, referencesBetween, referencesIn, sortReferences } from "./references.ts";
import { numbersAfterCode, referencesOfNumbers } from "./numberReference.ts";
import { findMain } from "./programStart.ts";
import type { WalkResult } from "./result.ts";
import { SortedPositions } from "./sorted.ts";
import type { StubFinder } from "./stubs.ts";
import { Told } from "./told.ts";
import { type Surroundings, type Walk, type WalkSummary, walkFunction } from "./walk.ts";

/** More than what a screen shows. */
const MAX_RECENT = 200;

/**
 * Walks all functions. A function ends where the next one starts, so when a new start appears, the
 * function before it is walked again. The same happens when something outside reaches the middle
 * of a function. At the end, the parts that the compiler moved away go to their functions.
 */
export class Walker {
  /** The functions that `run` got to, with their parts. */
  private readonly walks = new Map<number, WalkSummary>();
  /** The last walks that something asked for. */
  private readonly recent = new Map<number, Walk>();
  /** null: `run` did not end. After that nothing changes. */
  result: WalkResult | null = null;
  /** Where functions and their parts start. */
  starts: SortedPositions;
  private readonly known: Set<number>;
  private readonly entries: Set<number>;
  private readonly jumps: Jumps;
  private readonly extents: Extents;
  readonly parts: Parts;
  /** Data that code points to. It only grows, so the sizes of the tables cannot change forever. */
  private readonly data = new Set<Address>();
  private readonly codeReferences = new Set<number>();
  readonly endless: Endless;
  private readonly told: Told;
  dataAfter: Surroundings["dataAfter"] = null;

  constructor(private readonly code: Code, private readonly memory: Memory, private readonly image: Image, debugFunctions: readonly DebugFunction[], private readonly stubs: StubFinder, unwindInfo: () => UnwindInfo, corrections: Corrections) {
    this.extents = new Extents(code, image, debugFunctions);
    this.known = new Set(this.code.positionsOf([...image.functionHints.map((hint) => hint.address), ...debugFunctions.map(({ ranges }) => ranges[0]!.start)]));
    this.told = new Told(code, memory, corrections);
    for (const [position, isStart] of this.told.starts) this.known[isStart ? "add" : "delete"](position);
    this.entries = new Set(this.code.positionsOf(image.guardedCode.map(({ landingPad }) => landingPad)));
    this.starts = SortedPositions.from(this.known);
    this.endless = new Endless(code, memory, stubs, image, corrections);
    this.parts = new Parts(code, memory, image, stubs, unwindInfo, this.told);
    this.jumps = new Jumps(code, stubs, this.extents, this.parts);
  }

  /** Uses the result of an earlier `run` in the place of doing it again. */
  restore(result: WalkResult): void {
    this.starts = SortedPositions.of(result.starts);
    this.parts.restore(result.moved);
    this.finish(result);
    for (const stub of result.stubs) this.stubs.stubAt(stub); // so that what they jump to knows them
  }

  /** Stops after each function, so that whoever runs it can do something else in between. */
  *run(): Generator<void, void> {
    if (this.result) return;
    yield* this.follow(this.starts);
    yield* this.closeTables();
    // Last, because a pointer can also lead to a case of a switch, which is not a function.
    yield* this.followPointers(this.code.positionsOf(this.image.pointers.map(({ to }) => to).filter((to) => !this.code.isData(to))));
    yield* this.follow(this.add(this.code.positionsOf([this.main]), "call")); // the function before it can seem to go on into it
    const { likely, others } = findPointers(this.code, this.memory, this.stubs, this.image);
    yield* this.followPointers(likely);
    yield* this.tryPointers(numbersAfterCode(this.walks.values(), this.code, this)); // the gaps only have functions after padding, or after another one that nothing reached
    const parts = yield* this.fillGaps();
    // After the gaps, because the function of a switch can be in one, and then its cases are not functions.
    yield* this.tryPointers(others);
    yield* this.followParts(parts);
    yield* this.joinParts();
    const walks = [...this.walks.values()];
    this.finish({
      starts: this.starts.sorted,
      moved: this.parts.sorted,
      entries: SortedPositions.from(this.entries).sorted,
      stubs: this.starts.sorted.filter((start) => this.stubs.stubAt(start) !== null),
      endless: this.endless.sorted,
      ranges: Int32Array.from(walks.flatMap(({ ranges }) => ranges).sort((a, b) => a.start - b.start).flatMap(({ start, end }) => [start, end])),
      data: sortAddresses(this.data),
      references: sortReferences(walks.flatMap(({ references, codeNumbers }) => [references, referencesOfNumbers(codeNumbers, this.known, this.code, this.memory)])),
    });
  }

  private finish(result: WalkResult): void {
    this.result = result;
    this.dataAfter = findNext(result.data);
    this.endless.restore(result.endless);
    // Without these, a large program needs much less memory.
    for (const part of [this.walks, this.known, this.entries, this.data, this.codeReferences, this.jumps]) part.clear();
  }

  /** The walk of a function. When `run` did not get to it yet, this walks it now. */
  walkOf(start: number): Walk {
    const known = this.recent.get(start);
    if (known) return known;
    const walk = this.walk(start, this.result ? SortedPositions.of(this.result.entries) : SortedPositions.from(this.entries));
    if (!this.result && !this.walks.has(start)) return walk; // it can still change
    this.recent.set(start, walk);
    if (this.recent.size > MAX_RECENT) this.recent.delete(this.recent.keys().next().value!);
    return walk;
  }

  get main(): Address | null {
    return findMain(this.image.entry, this.code, (start) => (this.stubs.stubAt(start) ? null : this.walkOf(start)));
  }

  /** The code that uses a range of `Memory.offsetOf`, in the functions that `run` got to. */
  *referencesTo(start: number, end: number): Generator<Reference, void> {
    if (this.result) return yield* referencesBetween(this.result.references, start, end);
    for (const { references } of this.walks.values()) yield* referencesIn(references, start, end);
  }

  /** The start of the function, or of the part of one, that has the code at a position. The first byte of a part counts even when nothing reaches it. */
  startOf(position: number): number | null {
    const start = this.starts.atOrBefore(position);
    if (start === undefined) return null;
    if (start === position && this.parts.has(start)) return start;
    const stub = this.stubs.stubAt(start);
    if (!stub && this.result) return isInRanges(this.result.ranges, start, position) ? start : null;
    const owner = this.parts.functionOf(start);
    const ranges = stub ? [{ start, end: start + stub.size }] : (this.walks.get(owner) ?? this.walkOf(owner)).ranges;
    return ranges.some((range) => position >= range.start && position < range.end) ? start : null;
  }

  private *followPointers(places: readonly number[]): Generator<void, void> {
    for (;;) {
      const changed = this.add([...places, ...this.codeReferences].filter((position) => !this.isReached(position)), "pointer");
      if (changed.length === 0) return;
      yield* this.follow(changed);
      yield* this.closeTables();
    }
  }

  /** Follows the pointers to code that nothing reached and that behaves like a function. */
  private *tryPointers(places: readonly number[]): Generator<void, void> {
    for (;;) {
      const entries = SortedPositions.from(this.entries);
      const found = places.filter((place) => {
        const walk = this.entries.has(place) || this.known.has(place) ? null : this.walkUnused(place, entries); // an entry runs after an exception, and a stub is known without a walk
        return walk !== null && behavesLikeFunction(walk, place, this.code);
      });
      if (found.length === 0) return;
      yield* this.followPointers(found);
    }
  }

  /** The walk of a place that nothing reached. null: it cannot be a function. */
  private walkUnused(position: number, entries: SortedPositions): Walk | null {
    if (this.isReached(position) || this.extents.hasInside(position) || this.extents.isUnlisted(position) || this.stubs.isLazyPart(position) || this.told.starts.get(position) === false) return null;
    const walk = this.walk(position, entries);
    return isWholeFunction(walk, this.code, this.known, (place) => this.isReached(place)) ? walk : null;
  }

  /** Finds the functions that nothing calls, in the code that nothing reached. Gives the places there that continue a function. */
  private *fillGaps(): Generator<void, number[]> {
    const isPacked = hasNoPadding([...this.starts].filter((start) => !this.stubs.stubAt(start)), this.code);
    const entries = SortedPositions.from(this.entries);
    const found: number[] = [], parts: number[] = [];
    for (const gap of findGaps([...this.walks.values()].flatMap(({ ranges }) => ranges), this.code.places())) {
      found.push(...this.stubs.unusedIn(gap));
      for (const { position, walk } of functionsIn(gap, this.code, isPacked, (position) => this.walkUnused(position, entries))) {
        (continuesFunction(walk, position, this.code) ? parts : found).push(position);
      }
      yield;
    }
    yield* this.follow(this.add(found, "call"));
    yield* this.closeTables();
    yield* this.followPointers([]); // what the new code points to
    return parts;
  }

  /** Gives the places that continue a function to the one before them. A function that jumps to one says better whose it is, so this is after all of them. */
  private *followParts(parts: readonly number[]): Generator<void, void> {
    yield* this.follow(this.addNew(parts.filter((position) => !this.isReached(position)), (position) => {
      const start = this.starts.atOrBefore(position);
      return start === undefined || this.stubs.stubAt(start) !== null || this.code.regionEnd(start) <= position;
    }));
    yield* this.closeTables();
    yield* this.followPointers([]);
  }

  /** Takes the parts that the compiler moved away to their functions, now that everything that goes to them is known. */
  private *joinParts(): Generator<void, void> {
    for (;;) {
      const changed = new Set(this.parts.update(this.walks, this.starts));
      if (changed.size === 0) return;
      for (const place of this.jumps.fromInside(this.walks, this.starts)) {
        this.entries.delete(place);
        changed.add(this.parts.functionOf(this.starts.atOrBefore(place)!));
      }
      // Between two steps, a question about one of these gets a new walk.
      for (const start of [...changed, ...[...changed].flatMap((start) => this.parts.of(start))]) {
        this.walks.delete(start);
        this.recent.delete(start);
      }
      yield* this.follow(changed);
      yield* this.closeTables();
      yield* this.followPointers([]);
    }
  }

  /** Walks these functions, and then what they lead to. */
  private *follow(pending: Iterable<number>): Generator<void, void> {
    // Their jumps wait. A call always reaches a function, so the calls go first.
    const waiting = new Set<number>();
    for (;;) {
      const entries = SortedPositions.from(this.entries);
      const calls: number[] = [];
      for (const start of pending) {
        if (this.stubs.stubAt(start)) continue;
        const walk = this.walk(start, entries);
        const jumps: number[] = [];
        for (const { kind, to, slot } of walk.exits) {
          const position = to === null ? null : this.code.positionOf(to);
          const target = this.stubs.reachedBy(to, slot);
          if (target?.kind === "function") calls.push(...this.code.positionsOf([target.address]));
          if (position !== null) (kind === "call" ? calls : jumps).push(position);
          else if (kind === "jump") walk.canReturn = true;
        }
        this.walks.set(start, { ranges: walk.ranges, openTables: walk.openTables, references: walk.references, canReturn: walk.canReturn, codeNumbers: walk.codeNumbers, jumps });
        waiting.add(start);
        this.recent.delete(start);
        for (const at of walk.data) this.data.add(at);
        for (const position of walk.codeReferences) this.codeReferences.add(position);
        yield;
      }
      let changed = this.add(calls, "call");
      if (changed.length === 0) changed = this.endless.update(this.walks);
      if (changed.length === 0) {
        const { places, isFunction } = this.jumps.read(waiting, this.walks, this.starts, (position) => this.isReached(position));
        changed = this.addNew(places, isFunction);
        waiting.clear();
      }
      if (changed.length === 0) return;
      pending = SortedPositions.from(changed);
    }
  }

  private walk(start: number, entries: SortedPositions): Walk {
    const { code, memory, stubs, dataAfter } = this;
    const pieces = [start, ...this.parts.of(start)].map((first) => ({ start: first, end: Math.min(this.starts.between(first + 1, code.size)[0] ?? Infinity, code.regionEnd(first)) }));
    return walkFunction(pieces, {
      code, memory, dataAfter, startsAsLinux: this.image.platform.system === "linux",
      isStartInFile: (position) => this.extents.startsAt(position), otherEntries: pieces.flatMap((piece) => [...entries.between(piece.start + 1, piece.end)]),
      importOf: (instruction) => stubs.importCalledBy(instruction),
      toldTargets: (jump) => this.told.targetsAt(jump),
      neverReturns: (call) => this.endless.endsAt(start, call), isToldToReturn: (call) => this.endless.isToldToReturn(start, call),
    });
  }

  /** Adds the places that are new, and gives the functions to walk because of them. A call always reaches a function, or what the user says that is inside one. A pointer can reach the middle of one, or data. */
  private add(places: readonly number[], from: "call" | "pointer"): number[] {
    const canRun = (position: number) => this.told.starts.get(position) !== false && (this.extents.canPointTo(position) || goesToFunction(this.walk(position, SortedPositions.from([])), this.code, this.known));
    return this.addNew(from === "call" ? places : places.filter(canRun), (position) => from === "call" || !this.extents.hasInside(position) || this.stubs.isInTable(position));
  }

  private addNew(places: readonly number[], isFunction: (position: number) => boolean): number[] {
    const added = places.filter((position) => {
      if (this.known.has(position) || this.entries.has(position)) return false;
      (this.told.starts.get(position) ?? isFunction(position) ? this.known : this.entries).add(position);
      return true;
    });
    const before = this.starts;
    this.starts = SortedPositions.from(this.known);
    // The function that has the place now, and the one that had it before. Many places can be in the same one.
    return [...new Set(added.flatMap((position) => [this.starts.atOrBefore(position) ?? [], before.atOrBefore(position) ?? []].flat()).map((start) => this.parts.functionOf(start)))];
  }

  /** Uses the data that the code points to as the end of the jump tables that have no check. */
  private *closeTables(): Generator<void, void> {
    for (let count = -1; count !== this.data.size;) {
      count = this.data.size;
      const dataAfter = this.dataAfter = findNext(sortAddresses(this.data));
      yield* this.follow([...this.walks].filter(([, walk]) => walk.openTables.some(({ table, end }) => dataAfter(table) !== end)).map(([start]) => start));
    }
  }

  private isReached(position: number): boolean {
    const start = this.starts.atOrBefore(position);
    const walk = start === undefined ? undefined : this.walks.get(this.parts.functionOf(start));
    return walk?.ranges.some((range) => position >= range.start && position < range.end) ?? false;
  }
}
