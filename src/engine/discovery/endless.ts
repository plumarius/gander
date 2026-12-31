import type { Instruction } from "../../decoder/index.ts";
import type { Image, Import, Platform } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Code } from "../code/code.ts";
import type { Corrections } from "../corrections/corrections.ts";
import type { Memory } from "../memory.ts";
import { importNeverReturns, nameNeverReturns } from "./noReturn.ts";
import type { StubFinder } from "./stubs.ts";
import type { Walk } from "./walk.ts";

/** What it needs to know of the walk of each function. `jumps`: where the ones that leave it go. */
type Walked = Pick<Walk, "references" | "canReturn"> & { jumps: readonly number[] };

/**
 * The functions that never return, because all their paths end in a call to another one like them, such as `abort`, or because of their name. The
 * code after a call to one of these is often another function. IDA and Ghidra look for them too.
 */
export class Endless {
  private readonly all: Set<number>;
  /** Whether functions and calls return, when their name or the user says it. Their code does not count then. */
  private readonly told: ReadonlyMap<number, boolean>;
  /** The same for imports. */
  private readonly imports = new Map<Import, boolean>();
  /** The ones that were here once. They cannot come back, so this always ends. */
  private readonly removed = new Set<number>();

  private readonly system: Platform["system"];

  constructor(private readonly code: Code, private readonly memory: Memory, private readonly stubs: StubFinder, { symbols, platform }: Image, { returns }: Corrections) {
    this.system = platform.system;
    const told = new Map(symbols.filter((symbol) => nameNeverReturns(symbol, platform.system)).map(({ address }) => [code.positionOf(address), false]));
    for (const [at, does] of returns) {
      const target = stubs.inSlot(at);
      if (target?.kind === "import") this.imports.set(target.import, does);
      else told.set(code.positionOf(at), does);
    }
    told.delete(null); // an address without code
    this.told = told as Map<number, boolean>;
    this.all = new Set([...this.told].filter(([, does]) => !does).map(([position]) => position));
  }

  get sorted(): Int32Array {
    return Int32Array.from(this.all).sort();
  }

  restore(sorted: Int32Array): void {
    this.all.clear();
    this.removed.clear();
    for (const start of sorted) this.all.add(start);
  }

  /** The code after a call in a function does not run. What the user says about the first instruction is about the function. */
  endsAt(start: number, { offset, flow, memory: slot }: Instruction): boolean {
    return this.toldOf(start, offset) ?? this.isReachedBy(flow.kind === "call" ? flow.to : null, slot);
  }

  /** The same, only when the user says it about that call. */
  toldOf(start: number, call: number): boolean | null {
    const does = call === start ? undefined : this.told.get(call);
    return does === undefined ? null : !does;
  }

  /** The user says that a call in a function, or the import that it reaches, returns. */
  isToldToReturn(start: number, call: Instruction): boolean {
    const imported = this.stubs.importCalledBy(call);
    return this.toldOf(start, call.offset) === false || (imported !== null && this.imports.get(imported) === true);
  }

  importNeverReturns(imported: Import): boolean {
    const does = this.imports.get(imported);
    return does === undefined ? importNeverReturns(imported, this.system) : !does;
  }

  isReachedBy(to: Address | null, slot: Address | null): boolean {
    const target = this.stubs.reachedBy(to, slot);
    if (target?.kind === "import") return this.importNeverReturns(target.import);
    const at = target?.address ?? to;
    const position = at === null ? null : this.code.positionOf(at);
    return position !== null && this.all.has(position);
  }

  /** Uses new walks, and gives the functions to walk again: those that call one whose answer changed. */
  update(walks: ReadonlyMap<number, Walked>): number[] {
    const changed = new Set<number>();
    for (let size = -1; size !== changed.size;) {
      size = changed.size;
      for (const [start, { canReturn, jumps }] of walks) {
        const isEndless = !canReturn && jumps.every((to) => this.all.has(to));
        if (isEndless === this.all.has(start) || this.told.has(start) || this.removed.has(start)) continue;
        if (isEndless) this.all.add(start);
        else {
          this.all.delete(start);
          this.removed.add(start);
        }
        changed.add(start);
      }
    }
    return changed.size === 0 ? [] : this.callersOf(changed, walks);
  }

  private callersOf(starts: ReadonlySet<number>, walks: ReadonlyMap<number, Walked>): number[] {
    const places = new Set([...starts].flatMap((start) => {
      const at = this.code.addressOf(start);
      return [at, ...this.stubs.of(at).map((stub) => this.code.addressOf(stub)), ...this.stubs.slotsOf(at)].map((at) => this.memory.offsetOf(at));
    }));
    const callers: number[] = [];
    for (const [start, { references }] of walks) {
      for (let i = 1; i < references.length; i += 2) {
        if (!places.has(references[i]!)) continue;
        callers.push(start);
        break;
      }
    }
    return callers;
  }
}
