import type { CallFrames, DebugFunction, GuardedCode, Image, Import } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Code } from "../code/code.ts";
import { type Corrections, NO_CORRECTIONS } from "../corrections/corrections.ts";
import type { Memory } from "../memory.ts";
import type { Call, CallTarget, DiscoveredFunction, SlotTarget } from "./function.ts";
import type { WalkResult } from "./result.ts";
import type { Reference } from "./references.ts";
import type { SortedPositions } from "./sorted.ts";
import { StubFinder } from "./stubs.ts";
import type { Walk } from "./walk.ts";
import { Walker } from "./walker.ts";

/**
 * The functions of an image that are known so far, in order of address. They never overlap. A part that the compiler moved
 * away belongs to its function, which `discover` finds at the end.
 * It starts with the ones that the file names. `discover` finds the others, and it can also change
 * where a function ends.
 */
export class Functions {
  private readonly finder: StubFinder;
  private readonly walker: Walker;
  private knownMain: Address | null | undefined;
  private byPad: ReadonlyMap<Address, GuardedCode[]> | undefined;

  constructor(private readonly code: Code, memory: Memory, private readonly image: Image, debugFunctions: readonly DebugFunction[], callFrames: () => CallFrames, corrections: Corrections = NO_CORRECTIONS) {
    this.finder = new StubFinder(code, image);
    this.walker = new Walker(code, memory, image, debugFunctions, this.finder, callFrames, corrections);
  }

  /** What `discover` found, for `restore`. null: it did not end. */
  get result(): WalkResult | null {
    return this.walker.result;
  }

  /** Uses what `discover` found in the same file at another time. */
  restore(result: WalkResult): void {
    this.walker.restore(result);
  }

  /** Finds functions from the hints of the file, and then from calls, jumps and pointers, in small steps. */
  discover(): Generator<void, void> {
    return this.walker.run();
  }

  /** The function that the start of the program gives to the libc. null: there is none, or gander does not know how the libc starts. */
  get main(): Address | null {
    if (this.knownMain !== undefined) return this.knownMain;
    const { main } = this.walker;
    if (this.walker.result) this.knownMain = main; // before that, the walk of the start can change
    return main;
  }

  get count(): number {
    return this.starts.size;
  }

  *[Symbol.iterator](): Generator<DiscoveredFunction, void> {
    for (const start of this.starts) yield this.describe(start);
  }

  /** The addresses of up to `count` functions, after skipping the first ones. */
  addresses(skip: number, count: number): Address[] {
    return Array.from(this.starts.slice(skip, count), (start) => this.code.addressOf(start));
  }

  /** How many functions start before an address, which can have no code. */
  countBefore(at: Address): number {
    let low = 0;
    let high = this.count;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.addresses(middle, 1)[0]! < at) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /** The function that starts at an address, or that has the part that starts there. */
  at(address: Address): DiscoveredFunction | null {
    const start = this.startAt(address);
    return start === null ? null : this.describe(this.walker.parts.functionOf(start));
  }

  /** A function starts at the address. */
  has(address: Address): boolean {
    const start = this.startAt(address);
    return start !== null && !this.walker.parts.has(start);
  }

  /** The code after a call to it does not run. */
  neverReturns(target: CallTarget): boolean {
    const { endless } = this.walker;
    return target.kind === "import" ? endless.importNeverReturns(target.import) : target.kind === "function" && endless.isReachedBy(target.address, null);
  }

  /** The code after a call of the function that starts at an address does not run. */
  endsAt(start: Address, { from, to }: Call): boolean {
    return this.walker.endless.toldOf(this.code.positionOf(start)!, this.code.positionOf(from)!) ?? this.neverReturns(to);
  }

  /** The import that the function at an address jumps to, when it is a stub. */
  importAt(address: Address): Import | null {
    const to = this.behindStub(address);
    return to?.kind === "import" ? to.import : null;
  }

  /** The function of this image that a stub jumps to. An address that has no such stub is its own. */
  realStart(address: Address): Address {
    const to = this.behindStub(address);
    return to?.kind === "function" ? to.address : address;
  }

  /** The import whose address the system writes at an address. */
  importInSlot(slot: Address): Import | null {
    const to = this.finder.inSlot(slot);
    return to?.kind === "import" ? to.import : null;
  }

  /** The function of this image whose address the system writes at an address, only for the code to reach it. */
  functionInSlot(slot: Address): Address | null {
    const to = this.finder.inSlot(slot);
    return to?.kind === "function" ? to.address : null;
  }

  /** The code that uses a range of `Memory.offsetOf`, in the functions that `discover` got to. */
  referencesTo(start: number, end: number): Generator<Reference, void> {
    return this.walker.referencesTo(start, end);
  }

  /** The first data after an address that the code points to. null: there is none, or `discover` did not end. */
  dataAfter(at: Address): Address | null {
    return this.walker.dataAfter?.(at) ?? null;
  }

  /** The imports that have stubs, with the addresses of the stubs. */
  *stubs(): Generator<[imported: Import, addresses: Address[]], void> {
    for (const imported of this.finder.byImport.keys()) yield [imported, this.stubsOfImport(imported)];
  }

  stubsOfImport(imported: Import): Address[] {
    return (this.finder.byImport.get(imported) ?? []).map((position) => this.code.addressOf(position));
  }

  /** The stubs that jump to a function of this image. */
  stubsOf(start: Address): Address[] {
    return this.finder.of(start).map((position) => this.code.addressOf(position));
  }

  /** The places where the system writes the address of a function of this image, only for the code to reach it. */
  slotsOf(start: Address): readonly Address[] {
    return this.finder.slotsOf(start);
  }

  /** The start of the function that has the code at an address. */
  startOf(at: Address): Address | null {
    const start = this.pieceAt(at);
    return start === null ? null : this.code.addressOf(this.walker.parts.functionOf(start));
  }

  /** The start of the part that has the code at an address, or of the function when the code is not in a part. */
  partOf(at: Address): Address | null {
    const start = this.pieceAt(at);
    return start === null ? null : this.code.addressOf(start);
  }

  /** Where the next function or part starts. null: it is the last one. */
  nextStart(start: Address): Address | null {
    const next = this.walker.starts.between(this.code.positionOf(start)! + 1, this.code.size)[0];
    return next === undefined ? null : this.code.addressOf(next);
  }

  /** The starts of the parts of the function that starts at an address. */
  partsOf(start: Address): Address[] {
    return this.walker.parts.of(this.code.positionOf(start)!).map((part) => this.code.addressOf(part));
  }

  /** By the landing pad. */
  private get guardedBy(): ReadonlyMap<Address, GuardedCode[]> {
    return (this.byPad ??= Map.groupBy(this.image.guardedCode, ({ landingPad }) => landingPad));
  }

  private behindStub(address: Address): SlotTarget | null {
    const start = this.startAt(address);
    return start === null ? null : this.finder.stubAt(start)?.to ?? null;
  }

  private get starts(): SortedPositions {
    return this.walker.parts.functionsOf(this.walker.starts);
  }

  private pieceAt(at: Address): number | null {
    const position = this.code.positionOf(at);
    return position === null ? null : this.walker.startOf(position);
  }

  private startAt(address: Address): number | null {
    const position = this.code.positionOf(address);
    return position !== null && this.walker.starts.atOrBefore(position) === position ? position : null;
  }

  private describe(start: number): DiscoveredFunction {
    const { code } = this;
    const at = code.addressOf(start);
    const stub = this.finder.stubAt(start);
    if (stub) return { kind: "stub", address: at, ...stub };
    const walk = this.walker.walkOf(start);
    const ranges = walk.ranges.map((range) => ({ address: code.addressOf(range.start), size: range.end - range.start }));
    const otherEntries = walk.otherEntries.map((position) => code.addressOf(position));
    return {
      kind: "code",
      address: at,
      ranges,
      parts: this.walker.parts.of(start).map((part) => ({ address: code.addressOf(part), size: (walk.ranges.findLast((range) => this.walker.starts.atOrBefore(range.start) === part)?.end ?? part) - part })),
      otherEntries,
      guarded: otherEntries.flatMap((entry) => this.guardedBy.get(entry) ?? []).sort((a, b) => (a.start < b.start ? -1 : 1)),
      calls: walk.exits.map((exit) => ({ from: code.addressOf(exit.from), to: this.describeTarget(exit) })),
      switches: walk.switches.map((found) => ({ ...found, from: code.addressOf(found.from) })),
      computedJumps: walk.computedJumps.map((position) => code.addressOf(position)),
      invalid: walk.invalid.map((position) => code.addressOf(position)),
    };
  }

  private describeTarget({ to: direct, slot }: Walk["exits"][number]): CallTarget {
    const { code } = this;
    const target = this.finder.reachedBy(direct, slot);
    if (target?.kind === "import") return target;
    const to = target?.address ?? direct;
    if (to === null) return { kind: "computed" };
    const position = code.positionOf(to);
    const start = position === null ? undefined : this.walker.starts.atOrBefore(position);
    if (start === undefined) return { kind: "outside", address: to };
    const owner = this.walker.parts.functionOf(start);
    return owner === position ? { kind: "function", address: to } : { kind: "insideFunction", address: to, function: code.addressOf(owner) };
  }
}
