import type { Image, UnwindInfo } from "../../loaders/index.ts";
import type { Code } from "../code/code.ts";
import type { Memory } from "../memory.ts";
import { SortedPositions } from "./sorted.ts";
import type { StubFinder } from "./stubs.ts";
import type { Told } from "./told.ts";
import type { Walk } from "./walk.ts";

/** `jumps`: where the ones that leave the function go. */
type Walked = Pick<Walk, "references" | "ranges"> & { jumps: readonly number[] };

/** The name that compilers give to a part, such as `parse.cold` or `parse.cold.3`. */
const PART_NAME = /\.cold(\.\d+)?$/;
/** The number of `rsp` in DWARF. */
const RSP = 7;
/** At the start of a function there is only this on the stack. */
const RETURN_ADDRESS = 8n;

/**
 * The parts of functions that the compiler moved away because they run rarely, and the function of each one. A part starts
 * with the registers and the stack of its function, so it says little alone. IDA and Ghidra put them together too.
 */
export class Parts {
  /** From the start of a part to the one of its function. */
  private readonly functions = new Map<number, number>();
  /** From the start of a function to its parts, in order. */
  private readonly parts = new Map<number, number[]>();
  /** Parts that their function does not reach any more. They cannot come back, so this always ends. */
  private readonly rejected = new Set<number>();
  /** What `isPart` said, which never changes. */
  private readonly known = new Map<number, boolean>();
  /** The last answer of `functionsOf`. */
  private last: { starts: SortedPositions; functions: SortedPositions } | null = null;
  private readonly named: ReadonlySet<number | null>;

  constructor(private readonly code: Code, private readonly memory: Memory, { symbols }: Image, private readonly stubs: StubFinder, private readonly unwindInfo: () => UnwindInfo, { starts }: Told) {
    for (const [start, isStart] of starts) if (isStart) this.known.set(start, false);
    this.named = new Set(symbols.filter(({ name }) => PART_NAME.test(name)).map(({ address }) => code.positionOf(address)));
  }

  /** The start of each part and then the one of its function, in order of the parts. */
  get sorted(): Int32Array {
    return Int32Array.from([...this.functions].sort(([a], [b]) => a - b).flat());
  }

  restore(sorted: Int32Array): void {
    for (let i = 0; i < sorted.length; i += 2) this.add(sorted[i]!, sorted[i + 1]!);
  }

  has(start: number): boolean {
    return this.functions.has(start);
  }

  /** The start of the function that has a part. A function is its own. */
  functionOf(start: number): number {
    return this.functions.get(start) ?? start;
  }

  /** The starts that are not the ones of parts. */
  functionsOf(starts: SortedPositions): SortedPositions {
    if (this.last?.starts !== starts) this.last = { starts, functions: this.functions.size === 0 ? starts : SortedPositions.of(starts.sorted.filter((start) => !this.has(start))) };
    return this.last.functions;
  }

  /** The parts of a function, in order. */
  of(start: number): readonly number[] {
    return this.parts.get(start) ?? [];
  }

  /** Finds parts with the walks of all functions, and gives the starts whose walks have to change. */
  update(walks: ReadonlyMap<number, Walked>, starts: SortedPositions): number[] {
    const changed = new Set<number>();
    for (const [part, start] of this.functions) {
      if (walks.get(start)!.ranges.some((range) => starts.atOrBefore(range.start) === part)) continue;
      this.last = null;
      this.functions.delete(part);
      this.parts.set(start, this.of(start).filter((other) => other !== part));
      this.rejected.add(part);
      changed.add(part).add(start);
    }

    const from = new Map<number, Set<number>>(); // a possible part -> the functions that jump to it
    for (const [start, { jumps }] of walks) {
      for (const to of jumps) {
        const part = starts.atOrBefore(to);
        if (part !== undefined && part !== start && this.isPart(part)) from.set(part, (from.get(part) ?? new Set()).add(start));
      }
    }
    for (const called of this.calledIn(walks, from.keys())) from.delete(called);
    for (const [part, callers] of from) {
      const told = this.toldFunctionOf(part);
      if (told !== null) {
        // Until the function gets to it, only other parts jump to it.
        if (!callers.has(told)) continue;
        this.add(part, told);
        changed.add(told);
        continue;
      }
      const [start, ...others] = callers;
      // When a part jumps to it, the next time that jump is one of the function of that part.
      if (others.length > 0 || this.has(start!) || this.isPart(start!)) continue;
      this.add(part, start!);
      changed.add(start!);
    }
    return [...changed];
  }

  private add(part: number, start: number): void {
    this.last = null;
    this.functions.set(part, start);
    this.parts.set(start, [...this.of(start), part].sort((a, b) => a - b));
  }

  /** The code at a start is not the one of a function, and nothing put it in one yet. */
  private isPart(start: number): boolean {
    if (this.functions.has(start) || this.rejected.has(start)) return false;
    let isPart = this.known.get(start);
    if (isPart === undefined) this.known.set(start, isPart = this.named.has(start) || this.toldFunctionOf(start) !== null || (this.startsInFrame(start) && !this.stubs.isLazyPart(start)));
    return isPart;
  }

  /** The function that the file says it is a part of. */
  private toldFunctionOf(start: number): number | null {
    const partOf = this.unwindInfo().entryAt(this.code.addressOf(start))?.partOf ?? null;
    return partOf === null ? null : this.code.positionOf(partOf);
  }

  /** The rules for exceptions say that there is more on the stack than what a call leaves, or that another register has its place. */
  private startsInFrame(start: number): boolean {
    const at = this.code.addressOf(start);
    const isInFrame = (at: bigint) => {
      const frame = this.unwindInfo().frameAt(at)?.frameAddress;
      return frame !== undefined && "register" in frame && !(frame.register === RSP && frame.offset === RETURN_ADDRESS);
    };
    const { size, writes, flow } = this.code.block(start)[0]!;
    // GCC puts a `nop` before a part that starts with the code after an exception, and the true rule comes after it.
    return isInFrame(at) || (size === 1 && writes === 0 && flow.kind === "next" && isInFrame(at + 1n));
  }

  /** Which of these starts have a call that goes to them. A part has none. */
  private *calledIn(walks: ReadonlyMap<number, Walked>, starts: Iterable<number>): Generator<number, void> {
    const byOffset = new Map(Iterator.from(starts).map((start) => [this.memory.offsetOf(this.code.addressOf(start)), start]));
    for (const { references } of walks.values()) {
      for (let i = 0; i < references.length; i += 2) {
        const start = byOffset.get(references[i + 1]!);
        if (start !== undefined && this.code.block(references[i]!)[0]!.flow.kind === "call") yield start;
      }
    }
  }
}
