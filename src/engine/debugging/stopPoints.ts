import type { HeapCode, HeapUse, StopReason } from "../../debugger/index.ts";
import { type Address, hex } from "../../shared/index.ts";
import { keyOf, type Location } from "../project/linkScope.ts";
import type { ProcessPlaces } from "../run/processPlaces.ts";
import type { Process } from "./process.ts";
import type { Write } from "./watches.ts";

/** One thing that the user wants the program to stop at. `text`: what the user called it. */
export type StopPoint = { text: string } & (
  /** `at`: all its places, because a function of a static program can have two stubs. `isInLibrary`: a library can have it, and `at` is what is left when none does. */
  | { kind: "place"; at: readonly Location[]; isInLibrary: boolean }
  /** `at`: a place of a file, or an address of the process, which is the same in each run of QEMU. */
  | { kind: "write"; at: Location | Address; size: number }
  /** Next to a block of `malloc`, or in one that is free. */
  | { kind: "badUse"; how: HeapUse }
  | { kind: "call"; number: number }
);

export const placeAt = (at: Location, text = hex(at.address)): StopPoint => ({ kind: "place", text, at: [at], isInLibrary: false });

const hasPlace = ({ at }: { at: readonly Location[] }, place: Location) => at.some((each) => keyOf(each) === keyOf(place));

/** All that the user wants the program to stop at. All the processes of a run have the same ones, and each one only has the addresses. */
export class StopPoints {
  /** Those that the program got to, in any of its processes. */
  private readonly reached = new Set<StopPoint>();

  constructor(public all: readonly StopPoint[] = []) {}

  /** Those of one kind. */
  of<Kind extends StopPoint["kind"]>(kind: Kind): (StopPoint & { kind: Kind })[] {
    return this.all.filter((point): point is StopPoint & { kind: Kind } => point.kind === kind);
  }

  /** The user adds a place while the program runs, or takes it away. */
  setPlace(at: Location, isOn: boolean): void {
    this.all = this.all.filter((point) => point.kind !== "place" || !hasPlace(point, at));
    if (isOn) this.all = [...this.all, placeAt(at)];
  }

  /** Looks for the places that are in libraries, because only a process knows which ones there are. */
  async findInLibraries(find: (name: string, library: string | null) => Promise<Location | { problem: string }>): Promise<{ problem: string } | null> {
    for (const point of this.of("place")) if (point.isInLibrary) {
      const [, library = null, name = point.text] = /^([^:]+):([^:].*)$/.exec(point.text) ?? [];
      const found = await find(name, library);
      // In the library, it also stops for the calls of other libraries. Without one place there, the calls of the program are what is left.
      if (!("problem" in found)) point.at = [found];
      else if (point.at.length === 0) return found;
    }
    return null;
  }

  /** Gives a process all of them. `findHeap`: finds its `malloc`. The answer is the first one that it cannot have, and it still gets the others. */
  async put(process: Process, places: ProcessPlaces, findHeap: () => Promise<HeapCode | null>): Promise<{ problem: string } | null> {
    let problem: string | null = null;
    await this.putPlaces(process, places);
    for (const { text: name, at, size } of this.of("write")) {
      const found = typeof at === "bigint" ? at : places.toProcess(at);
      if (found === null || !(await process.watches.add({ name, at: found, size }))) problem ??= `this server cannot stop when something writes ${size} bytes at ${name}`;
    }
    const uses = new Set(this.of("badUse").map(({ how }) => how));
    if (uses.size > 0) {
      const heap = await findHeap();
      if (heap === null) problem ??= "gander does not find malloc in the program or in its libraries, so it does not know which memory is of a block";
      else if (!(await process.target.stopAtBadUses(heap, uses))) problem ??= `only the QEMU of gander knows the blocks of malloc, so ${[...uses].map((use) => `bad-${use}`).join(" and ")} does not go with --debug`;
    }
    const calls = this.of("call").map(({ number }) => number);
    if (calls.length > 0 && !(await process.target.stopAtCalls(calls))) problem ??= "this server cannot stop at system calls";
    return problem === null ? null : { problem };
  }

  /** Puts the places whose files are in the memory of the process. The others wait. */
  async putPlaces(process: Process, places: ProcessPlaces): Promise<void> {
    for (const at of this.of("place").flatMap(({ at }) => at)) {
      const found = places.toProcess(at);
      if (found !== null && !process.breakpoints.has(found)) await process.setBreakpoint(found, true);
    }
  }

  /** What the user called a place. */
  nameOf(at: Location): string | null {
    return this.pointAt(at)?.text ?? null;
  }

  /** A process stopped. `at`: where it is. `written`: what it wrote to, when that stopped it. */
  gotTo(reason: StopReason, at: Location | null, written: Write | null = null): void {
    const isReached = (point: StopPoint) => {
      switch (point.kind) {
        case "place": return at !== null && this.pointAt(at) === point;
        case "write": return written?.name === point.text;
        case "badUse": return reason.kind === "badUse" && reason.how === point.how;
        case "call": return reason.kind === "entersSystem" && reason.call === point.number;
      }
    };
    for (const point of this.all) if (isReached(point)) this.reached.add(point);
  }

  /** What the program did not do, such as `get to parse`. */
  get missed(): string[] {
    const missed = <Kind extends StopPoint["kind"]>(kind: Kind) => this.of(kind).filter((point) => !this.reached.has(point));
    return [...new Set([
      ...missed("place").filter((point) => point.at.some((at) => this.pointAt(at) === point)).map(({ text }) => `get to ${text}`),
      ...missed("write").map(({ text }) => `write to ${text}`),
      ...missed("badUse").map(({ how }) => `${how} next to a block of malloc, or in one that is free`),
      ...missed("call").map(({ text }) => `get to ${text}`),
    ])];
  }

  /** The bad uses of the heap that it has, when the program did none of them. */
  get missedUses(): ReadonlySet<HeapUse> {
    const uses = this.of("badUse");
    return new Set(uses.some((point) => this.reached.has(point)) ? [] : uses.map(({ how }) => how));
  }

  /** Two texts can be the same place, and the last one gives it its name. */
  private pointAt(at: Location): StopPoint | undefined {
    return this.of("place").findLast((point) => hasPlace(point, at));
  }
}
