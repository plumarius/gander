import type { Instruction, Operand, Operation, Register } from "../../decoder/index.ts";
import { type Address, address } from "../../shared/index.ts";

/** What a register can hold, as far as a jump table needs it. Two equal objects are the same value. */
export type Value =
  /** `added`: the number that the code added last to another value to get this one. A subtraction has a negative one. */
  | { kind: "unknown"; id: number; added: bigint; byteOf: ByteTable | null }
  | { kind: "address"; at: Address }
  /** The address of one entry of a table. The table is at 0 until the code adds its address. */
  | { kind: "entryAddress"; table: Address; index: Value; scale: number }
  /** One entry of a table. */
  | { kind: "entry"; table: Address; index: Value; width: number }
  /** An entry plus a fixed address. */
  | { kind: "sum"; base: Address; entry: Value & { kind: "entry" } };

/** Where a byte came from: a table with one for each value of the index. */
interface ByteTable { table: Address; index: Value }

const REGISTERS = 16;
let nextId = 0;

/** "checked": the program compares it, and goes to `otherwise` when it is not below. "masked": it only keeps the low bits, so the real limit can be lower. */
export type Limit = { below: bigint; from: "checked"; otherwise: Address } | { below: bigint; from: "masked" }

/** A place in memory: a fixed distance from a value that does not change. */
interface Place { key: string; base: Value | null; displacement: bigint; width: number }

const NOWHERE = address(0n);
const move = (at: Address, distance: bigint) => address(BigInt.asUintN(64, at + distance));
const unknown = (added = 0n, byteOf: ByteTable | null = null): Value => ({ kind: "unknown", id: nextId++, added, byteOf });

/** The values on one path through a function. */
export class PathValues {
  private constructor(
    private readonly registers: Value[],
    /** What is in the places of memory that the program used, as far as no other write can have changed it. */
    private readonly loads: Map<string, Place & { value: Value }>,
    private readonly limits: Map<Value, Limit>,
    /** The low bits of a value, by value and mask. Two copies with the same mask are the same value. */
    private readonly masked: Map<string, Value>,
    /** The values that the code uses with fewer than 4 bytes, by their size. */
    private readonly narrow: Map<Value, number>,
    private compared: { value: Value; with: bigint } | null,
    /** What the registers had when the function started. */
    private readonly given: readonly Value[],
    /** The registers that a called function may change, with one bit for each. */
    private readonly changedByCalls: number,
  ) {}

  static atStart(changedByCalls: number): PathValues {
    const given = Array.from({ length: REGISTERS }, () => unknown());
    return new PathValues([...given], new Map(), new Map(), new Map(), new Map(), null, given, changedByCalls);
  }

  fork(): PathValues {
    return new PathValues([...this.registers], new Map(this.loads), new Map(this.limits), new Map(this.masked), new Map(this.narrow), this.compared, this.given, this.changedByCalls);
  }

  register(register: Register): Value {
    return this.registers[register]!;
  }

  /** The register that had the value when the function started. null: the value is another one. */
  givenIn(value: Value): Register | null {
    const register = this.given.indexOf(value);
    return register < 0 ? null : register;
  }

  /** What the value is below on this path. */
  limitOf(value: Value): Limit | null {
    return this.limits.get(value) ?? null;
  }

  /** The size of the value, when the code uses fewer than 4 of its bytes. */
  narrowSizeOf(value: Value): number | null {
    return this.narrow.get(value) ?? null;
  }

  /** Follows one instruction, except for the choice of a conditional jump. */
  apply({ operation, access, writes, writesMemory, writesFlags, flow }: Instruction): void {
    const result = "to" in operation ? { register: operation.to, value: this.resultOf(operation) }
      : operation.kind === "addNumber" ? { register: operation.register, value: unknown(operation.number) }
      // `sub edi, 5` compares, and writes the register too.
      : operation.kind === "compareRegister" && writes !== 0 ? { register: operation.register, value: unknown(-BigInt.asIntN(operation.width * 8, operation.with)) } : null;
    if (writesFlags) this.compared = null;
    if (operation.kind === "compareRegister") this.compared = { value: this.register(operation.register), with: operation.with };
    if (operation.kind === "compareMemory") this.compared = { value: this.load(operation.operand, operation.width), with: operation.with };
    if (operation.kind === "addNumber" && operation.isSubtraction && operation.number < 0n) this.compared = { value: this.register(operation.register), with: -operation.number };
    const stored = operation.kind === "store" && operation.from !== null && operation.width >= 4 ? this.register(operation.from) : null;
    // `rep stosq` writes many times, and its register goes with it.
    const isOnePlace = access !== null && access.width > 0 && (access.base === null || ((writes >> access.base) & 1) === 0);
    const place = operation.kind === "store" ? this.placeOf(operation.at, operation.width) : writesMemory && isOnePlace ? this.placeOf(access, access.width) : null;
    const changed = flow.kind === "call" ? this.changedByCalls : writes;
    for (let register = 0; changed >> register; register++) if ((changed >> register) & 1) this.registers[register] = unknown();
    if (writesMemory || flow.kind === "call") this.forget(place);
    if (place && stored) this.loads.set(place.key, { ...place, value: stored });
    if (result) this.registers[result.register] = result.value;
  }

  /** Learns from a conditional jump that the program took or did not take. `otherwise`: where the other choice goes. */
  choose({ flow }: Instruction, taken: boolean, otherwise: Address): void {
    if (flow.kind !== "conditionalJump" || !this.compared) return;
    const { value, with: number } = this.compared;
    if (flow.condition === (taken ? "below" : "aboveOrEqual")) this.limits.set(value, { below: number, from: "checked", otherwise });
    if (flow.condition === (taken ? "belowOrEqual" : "above")) this.limits.set(value, { below: number + 1n, from: "checked", otherwise });
  }

  /** The value at a place in memory. */
  load(from: Operand, width: number): Value {
    const at = this.locate(from);
    if (at.kind === "entryAddress") return at.scale === width ? { kind: "entry", table: at.table, index: at.index, width } : unknown();
    const place = this.placeOf(from, width);
    if (!place) return unknown(0n, width === 1 ? this.byteTable(from) : null);
    let known = this.loads.get(place.key);
    if (!known) this.loads.set(place.key, known = { ...place, value: unknown() });
    return known.value;
  }

  /** The place in memory that has a value on this path. null: it did not come from one. */
  placeWith(value: Value): { base: Value | null; displacement: bigint } | null {
    for (const place of this.loads.values()) if (place.value === value) return place;
    return null;
  }

  /** null: the address depends on an index, or on something that the code computed. */
  private placeOf({ base: register, index, displacement }: Operand, width: number): Place | null {
    const base = register === null ? null : this.register(register);
    if (index !== null || (base !== null && base.kind !== "unknown")) return null;
    return { key: `${base?.id ?? ""}+${displacement}`, base, displacement, width };
  }

  /** For an address and an index, in any order. */
  private byteTable({ base, index, scale, displacement }: Operand): ByteTable | null {
    if (base === null || index === null || scale !== 1) return null;
    const [one, other] = [this.register(base), this.register(index)];
    if (one.kind === "address") return { table: move(one.at, displacement), index: other };
    return other.kind === "address" ? { table: move(other.at, displacement), index: one } : null;
  }

  /** After a write, only the places next to it, at a distance from the same value, are sure to be as before. */
  private forget(written: Place | null): void {
    for (const [key, { base, displacement: start, width }] of this.loads) {
      const isApart = written?.base === base && (start >= written.displacement + BigInt(written.width) || written.displacement >= start + BigInt(width));
      if (!isApart) this.loads.delete(key);
    }
  }

  /** The address that an operand computes. */
  private locate({ base, index, scale, displacement }: Operand): Value {
    const start: Value = base === null ? { kind: "address", at: NOWHERE } : this.register(base);
    const step = index === null ? null : this.register(index);
    const at = step === null ? start : this.add(start, scale === 1 ? step : { kind: "entryAddress", table: NOWHERE, index: step, scale });
    if (displacement === 0n) return at;
    if (at.kind === "address") return { kind: "address", at: move(at.at, displacement) };
    return at.kind === "entryAddress" ? { ...at, table: move(at.table, displacement) } : unknown(displacement);
  }

  private resultOf(operation: Extract<Operation, { to: Register }>): Value {
    switch (operation.kind) {
      case "copy": {
        const value = this.register(operation.from);
        if (operation.width < 4) this.narrow.set(value, operation.width);
        return value;
      }
      case "load": return this.load(operation.from, operation.width);
      case "add": return this.add(this.register(operation.to), this.register(operation.from));
      case "mask": return operation.with < 0n ? unknown() : this.mask(this.register(operation.to), operation.with);
      case "address": return this.locate(operation.of);
      case "addSmall": return unknown(operation.number);
      case "multiply": return unknown();
    }
  }

  private mask(value: Value, mask: bigint): Value {
    if (value.kind !== "unknown") return unknown();
    const key = `${value.id}&${mask}`;
    let result = this.masked.get(key);
    if (!result) {
      this.masked.set(key, result = unknown());
      this.limits.set(result, { below: mask + 1n, from: "masked" });
    }
    return result;
  }

  private add(a: Value, b: Value): Value {
    if (b.kind === "address" && a.kind !== "address") return this.add(b, a);
    if (a.kind !== "address") return unknown();
    if (b.kind === "entry") return { kind: "sum", base: a.at, entry: b };
    return b.kind === "entryAddress" ? { ...b, table: move(b.table, a.at) } : unknown();
  }
}
