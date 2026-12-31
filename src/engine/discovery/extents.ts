import type { DebugFunction, Image } from "../../loaders/index.ts";
import type { Code } from "../code/code.ts";
import { SortedPositions } from "./sorted.ts";

/** What the file says about where its functions are. */
export class Extents {
  private readonly ends = new Map<number, number>();
  private readonly starts: SortedPositions;
  /** The functions that a pointer can reach. null: the file does not say it. */
  private readonly reachable: ReadonlySet<number> | null;
  private readonly unlisted = new Set<number>();

  constructor(code: Code, image: Image, debugFunctions: readonly DebugFunction[]) {
    this.reachable = reachableByPointers(code, image);
    for (const { start, size } of [...image.codeExtents, ...debugFunctions.flatMap(({ ranges }) => ranges.slice(0, 1))]) {
      const position = code.positionOf(start);
      if (position !== null) this.ends.set(position, Math.max(this.ends.get(position) ?? 0, position + Number(size)));
    }
    this.starts = SortedPositions.from(this.ends.keys());
  }

  startsAt(position: number): boolean {
    return this.ends.has(position);
  }

  /** The position is after the start of a function and before its end. */
  hasInside(position: number): boolean {
    const start = this.starts.atOrBefore(position);
    return start !== undefined && start !== position && position < this.ends.get(start)!;
  }

  /** Notes that a pointer goes to a position. false: the file does not list it, so it is most times data between the functions, such as a text. */
  canPointTo(position: number): boolean {
    if (!this.reachable || this.reachable.has(position) || this.hasInside(position)) return true;
    this.unlisted.add(position);
    return false;
  }

  /** A pointer goes to the position, and the file does not list it. */
  isUnlisted(position: number): boolean {
    return this.unlisted.has(position);
  }
}

/**
 * A file with Control Flow Guard lists every function that a call of a pointer can reach. The slot of an import can also go first to the code
 * that loads its library. What the processor runs by itself is not here, such as the interrupts of a kernel.
 */
function reachableByPointers(code: Code, { functionHints, imports, pointers }: Image): Set<number> | null {
  if (!functionHints.some(({ origin }) => origin === "pointerCheck")) return null;
  const slots = new Set(imports.flatMap((entry) => entry.slots));
  const loaders = pointers.filter(({ at }) => slots.has(at)).map(({ to }) => to);
  return new Set(code.positionsOf([...functionHints.map(({ address }) => address), ...loaders]));
}
