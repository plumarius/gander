import type { Instruction } from "../../decoder/index.ts";
import type { Image, Import } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Code } from "../code/code.ts";
import type { SlotTarget, Stub } from "./function.ts";
import type { Piece } from "./gaps.ts";

/** endbr64: a mark for indirect jumps that does nothing here. */
const ENDBR64 = "f30f1efa";

/** jmp [rip + ...], with or without what compilers and linkers put before it. */
const JUMP = /^(?:f30f1efa)?(?:f2)?ff25/;

/** push [rip + ...]; jmp [rip + ...] */
const FIRST_STUB = /^ff35.{8}(?:f2)?ff25/;

type FoundStub = Pick<Stub, "to" | "size">;

/** Knows what a piece of code reaches through a stub or a slot. */
export class StubFinder {
  private readonly bySlot: ReadonlyMap<Address, SlotTarget>;
  private readonly variables: ReadonlySet<Address>;
  private readonly slots = new Map<Address, Address[]>();
  private readonly stubs = new Map<number, FoundStub | null>();
  private readonly ofImports = new Map<Import, number[]>();
  private readonly ofFunctions = new Map<Address, number[]>();

  constructor(private readonly code: Code, { imports, variableSlots, pointers, choices }: Image) {
    this.variables = new Set(variableSlots);
    this.bySlot = new Map<Address, SlotTarget>([
      ...pointers.filter(({ to, slot }) => slot && code.positionOf(to) !== null).map(({ at, to }) => [at, { kind: "function", address: to }] as const),
      // The function that chooses has the name, and the ones to choose from are `__memcpy_avx_unaligned` and others.
      ...choices.map(({ slot, resolver }) => [slot, { kind: "function", address: resolver }] as const),
      ...imports.flatMap((entry) => entry.slots.map((slot) => [slot, { kind: "import", import: entry }] as const)),
    ]);
    for (const [slot, to] of this.bySlot) if (to.kind === "function") add(this.slots, to.address, slot);
  }

  /** What a call reaches, through a stub or through the place where the system writes its address. */
  reachedBy(to: Address | null, slot: Address | null): SlotTarget | undefined {
    const position = to === null ? null : this.code.positionOf(to);
    if (position !== null) return this.stubAt(position)?.to;
    // The program can call something else through a variable.
    return slot === null || this.variables.has(slot) ? undefined : this.bySlot.get(slot);
  }

  /** What has the address that the system writes at an address when it loads the image. */
  inSlot(slot: Address): SlotTarget | undefined {
    return this.bySlot.get(slot);
  }

  importCalledBy({ flow, memory: slot }: Instruction): Import | null {
    const target = flow.kind === "call" ? this.reachedBy(flow.to, slot) : undefined;
    return target?.kind === "import" ? target.import : null;
  }

  /** The stub at a position, if the code there only jumps through a slot. */
  stubAt(position: number): FoundStub | null {
    let stub = this.stubs.get(position);
    if (stub === undefined) {
      this.stubs.set(position, stub = this.readStub(position));
      if (stub?.to.kind === "import") add(this.ofImports, stub.to.import, position);
      else if (stub) add(this.ofFunctions, stub.to.address, position);
    }
    return stub;
  }

  /** A stub of a table has no padding before it, so it does not look like a function, and a pointer can be all that uses it. */
  startsStub(at: Address): boolean {
    const position = this.code.positionOf(at);
    return position !== null && JUMP.test(this.code.bytes(position, 9).toHex()) && this.stubAt(position) !== null;
  }

  /** The stubs in a piece of code that nothing uses. They have no padding between them, and the end of a function can also be such a jump, so only what a table has is sure. */
  unusedIn({ start, end }: Piece): number[] {
    const found: number[] = [];
    for (let at = start; at < end; at++) {
      if (!this.code.isAligned(at) || !JUMP.test(this.code.bytes(at, 9).toHex())) continue;
      if (this.isInTable(at)) found.push(at);
    }
    return found;
  }

  /** The unwind information has one record for a whole table of stubs, so these are functions although they seem to be inside another one. */
  isInTable(position: number): boolean {
    const stub = this.stubAt(position);
    return stub !== null && (this.code.bytes(position, 4).toHex() === ENDBR64 || this.isLazyPart(position + stub.size));
  }

  /** The stubs of imports found so far. Two libraries can have something with the same name, so a name does not say which import it is. */
  get byImport(): ReadonlyMap<Import, readonly number[]> {
    return this.ofImports;
  }

  /** The stubs found so far that jump to a function of the image. */
  of(start: Address): readonly number[] {
    return this.ofFunctions.get(start) ?? [];
  }

  /** The slots with the address of a function of the image. */
  slotsOf(start: Address): readonly Address[] {
    return this.slots.get(start) ?? [];
  }

  /**
   * The part of a stub that runs only the first time, when the system has not written the address yet: `push 3; jmp first`. All
   * of them go to the same place: `push [rip + 8]; jmp [rip + 16]`.
   */
  isLazyPart(position: number): boolean {
    return this.code.block(position).some(({ flow }) => {
      const to = flow.kind === "jump" && flow.to !== null ? this.code.positionOf(flow.to) : position;
      return to !== null && FIRST_STUB.test(this.code.bytes(to, 9).toHex());
    });
  }

  private readStub(position: number): FoundStub | null {
    const block = this.code.block(position);
    const first = block[0]!;
    const jump = first.size === 4 && this.code.bytes(position, 4).toHex() === ENDBR64 ? block[1] : first;
    if (jump?.flow.kind !== "jump" || jump.flow.to !== null || jump.memory === null) return null;
    const to = this.reachedBy(null, jump.memory);
    return to ? { to, size: jump.offset + jump.size - position } : null;
  }
}

function add<Key, Value>(values: Map<Key, Value[]>, key: Key, value: Value): void {
  const known = values.get(key);
  if (known) known.push(value);
  else values.set(key, [value]);
}
