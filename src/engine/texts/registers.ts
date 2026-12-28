import type { Instruction, Operand, Register } from "../../decoder/index.ts";
import type { Address } from "../../shared/index.ts";

/** A byte in memory: a fixed distance from a value. Two bytes with the same `base` are in the same thing. */
export interface BytePlace { base: string; offset: number }

/** A byte that the program compares with a number, and is equal on the path that goes on. */
export interface EqualByte extends BytePlace {
  is: number;
  /** The code does not care if the letter is a capital. */
  inAnyCase: boolean;
  /** The instruction that has the number. */
  at: Address;
}

/** A byte of a register, that comes from memory. "upper" and "lower": the code made the letter so. */
interface LoadedByte extends BytePlace { letter: "asIs" | "upper" | "lower" }

type Value =
  | { kind: "number"; number: bigint }
  | { kind: "address"; at: BytePlace }
  /** The lowest byte first. */
  | { kind: "bytes"; bytes: readonly LoadedByte[] }
  /** It is zero when all these bytes are equal, as after `xor rax, qword ptr [rdi]`. */
  | { kind: "difference"; equal: readonly EqualByte[] };

const REGISTERS = 16;
/** The name of a value has the ones that it comes from. A longer one gets a new name. */
const MAX_NAME = 80;
const UPPER = 0xdfn;
const LOWER = 0x20n;

const byteOf = (number: bigint, i: number) => Number(BigInt.asUintN(64, number) >> BigInt(i * 8) & 0xffn);
let nextName = 0;
const unknown = (): Value => ({ kind: "address", at: { base: `${nextName++}`, offset: 0 } });

/** What the registers have on one path, as far as a text that the code compares needs it. */
export class TextRegisters {
  /** The bytes that are equal when the last comparison was. */
  equal: readonly EqualByte[] = [];
  private calls = 0;

  /** `changedByCalls`: the registers that a called function may change, with one bit for each. */
  constructor(private readonly changedByCalls: number, private readonly registers: Value[] = Array.from({ length: REGISTERS }, unknown)) {}

  fork(): TextRegisters {
    const made = new TextRegisters(this.changedByCalls, [...this.registers]);
    made.equal = this.equal;
    made.calls = this.calls;
    return made;
  }

  apply({ operation, writes, writesFlags, flow }: Instruction, at: Address): void {
    if (writesFlags) this.equal = [];
    const compared = this.comparedBy(operation, at);
    if (compared !== null) this.equal = compared;
    const result = this.resultOf(operation, at);
    if (flow.kind === "call") this.calls++;
    const changed = flow.kind === "call" ? this.changedByCalls : writes;
    for (let register = 0; changed >> register; register++) if ((changed >> register) & 1) this.registers[register] = unknown();
    if (result) this.registers[result.register] = result.value;
  }

  placeOf({ base, index, scale, displacement }: Operand): BytePlace {
    const start = base === null ? { base: "", offset: 0 } : this.placeIn(base);
    const step = index === null ? "" : `+${nameOf(this.placeIn(index))}*${scale}`;
    return { base: `${start.base}${step}`, offset: start.offset + Number(displacement) };
  }

  /** The number that an instruction writes to memory. null: it is not known. */
  numberIn(register: Register): bigint | null {
    const value = this.registers[register]!;
    return value.kind === "number" ? value.number : null;
  }

  private placeIn(register: Register): BytePlace {
    const value = this.registers[register]!;
    switch (value.kind) {
      case "address": return value.at;
      case "number": return { base: "", offset: Number(value.number) };
      // A pointer that comes from memory is the same one each time that the code reads it, until a call.
      case "bytes": return { base: `[${nameOf(value.bytes[0]!)}:${value.bytes.length}]${this.calls}`, offset: 0 };
      case "difference": return { base: `${nextName++}`, offset: 0 };
    }
  }

  private load(operand: Operand, width: number): Value {
    const { base, offset } = this.placeOf(operand);
    if (base.length > MAX_NAME || width > 8) return unknown();
    return { kind: "bytes", bytes: Array.from({ length: width }, (_, i) => ({ base, offset: offset + i, letter: "asIs" as const })) };
  }

  /** null: it is not a comparison. */
  private comparedBy(operation: Instruction["operation"], at: Address): readonly EqualByte[] | null {
    switch (operation.kind) {
      case "compareRegister": return equalBytes(at, this.registers[operation.register]!, { kind: "number", number: operation.with }, operation.width);
      case "compareMemory": return equalBytes(at, this.load(operation.operand, operation.width), { kind: "number", number: operation.with }, operation.width);
      case "compareRegisters": return equalBytes(at, this.registers[operation.register]!, this.registers[operation.from]!);
      case "compareWithMemory": return equalBytes(at, this.registers[operation.register]!, this.load(operation.operand, operation.width));
      case "addNumber": return operation.isSubtraction ? equalBytes(at, this.registers[operation.register]!, { kind: "number", number: -operation.number }) : null;
      case "xorNumber": case "xorRegister": case "xorMemory": case "orRegister": {
        const { value } = this.resultOf(operation, at)!;
        return value.kind === "difference" ? value.equal : null;
      }
      default: return null;
    }
  }

  private resultOf(operation: Instruction["operation"], at: Address): { register: Register; value: Value } | null {
    const valueOf = (register: Register) => this.registers[register]!;
    switch (operation.kind) {
      case "copy": return { register: operation.to, value: valueOf(operation.from) };
      case "load": return { register: operation.to, value: this.load(operation.from, operation.width) };
      case "address": {
        const place = this.placeOf(operation.of);
        return { register: operation.to, value: place.base === "" ? { kind: "number", number: operation.of.displacement } : { kind: "address", at: place } };
      }
      case "addNumber": {
        const { base, offset } = this.placeIn(operation.register);
        return { register: operation.register, value: base === "" ? unknown() : { kind: "address", at: { base, offset: offset + Number(operation.number) } } };
      }
      case "mask": return { register: operation.to, value: change(valueOf(operation.to), operation.with, UPPER, "upper", 0xffn) };
      case "orNumber": return { register: operation.register, value: change(valueOf(operation.register), operation.with, LOWER, "lower", 0n) };
      case "xorNumber": return { register: operation.register, value: difference(at, valueOf(operation.register), { kind: "number", number: operation.with }) };
      case "xorMemory": return { register: operation.register, value: difference(at, valueOf(operation.register), this.load(operation.operand, operation.width)) };
      case "xorRegister": return { register: operation.register, value: operation.register === operation.from ? { kind: "number", number: 0n } : difference(at, valueOf(operation.register), valueOf(operation.from)) };
      case "orRegister": {
        const [one, other] = [valueOf(operation.register), valueOf(operation.from)];
        const isBoth = one.kind === "difference" && other.kind === "difference";
        return { register: operation.register, value: isBoth ? { kind: "difference", equal: [...one.equal, ...other.equal] } : unknown() };
      }
      default: return null;
    }
  }
}

const nameOf = ({ base, offset }: BytePlace) => `${base}+${offset}`;

function difference(at: Address, one: Value, other: Value): Value {
  const equal = equalBytes(at, one, other);
  return equal.length > 0 ? { kind: "difference", equal } : unknown();
}

/** What is equal when a value from memory and a number are. Empty: they are something else. */
function equalBytes(at: Address, one: Value, other: Value, width = 8): readonly EqualByte[] {
  if (one.kind === "number") [one, other] = [other, one];
  if (one.kind !== "bytes" || other.kind !== "number") return [];
  const { number } = other;
  return one.bytes.slice(0, width).map(({ base, offset, letter }, i) => {
    const is = byteOf(number, i);
    const isLetter = letter === "upper" ? is >= 0x41 && is <= 0x5a : is >= 0x61 && is <= 0x7a;
    return { base, offset, is, inAnyCase: letter !== "asIs" && isLetter, at };
  });
}

/** `and eax, 0xdf` makes a capital, and `or eax, 0x20` the other one. `same`: the byte of the number that changes nothing. Anything else gives another value. */
function change(value: Value, number: bigint, wanted: bigint, letter: "upper" | "lower", same: bigint): Value {
  if (value.kind !== "bytes") return unknown();
  const bytes: LoadedByte[] = [];
  for (const [i, byte] of value.bytes.entries()) {
    const with_ = BigInt(byteOf(number, i));
    if (with_ === same) bytes.push(byte);
    else if (with_ === wanted) bytes.push({ ...byte, letter });
    else if (with_ === 0n && i > 0) break; // it only keeps the first ones
    else return unknown();
  }
  return { kind: "bytes", bytes };
}
