import type { Register, Side } from "../../decoder/index.ts";
import type { Address } from "../../shared/index.ts";
import { numberReference } from "../discovery/numberReference.ts";
import { describeAddress, describePointer, type PlaceReference, referenceText } from "../listing/reference.ts";
import type { OpenImage } from "../openImage.ts";
import { addExpressions, computeExpression, type Expression, expressionText, isComputed, multiply, named, takeBits } from "./expression.ts";
import { nameOfPlace } from "./frame.ts";
import { type Node, offsetOf } from "./node.ts";
import { sizeOfTyped } from "./typed.ts";
import type { History, Registers, ValueFlow } from "./valueFlow.ts";
import { nameIn } from "./variables.ts";

const MAX_DEPTH = 4;
/** In letters. For a longer one, the register that has it says more. */
const MAX_LENGTH = 60;
const MAX_STRING = 40;
const WORD = 8;
/** Real code has 2 or 3 in a row, and a loop can go on for ever. */
const MAX_COPIES = 8;

/** How the text says a value: the registers where the text will be, and the bytes of the value that count. */
interface Place { now: Registers; width: number; depth: number }

/** The bytes that a register has of its value. `signTo`: how many get their sign. null: the rest is 0. */
interface Taken { width: number; signTo: number | null }
/** The flow does not say how many. */
const NOT_KNOWN: Taken = { width: 0, signTo: null };
const ALL: Taken = { width: WORD, signTo: null };

/**
 * Says what a value is, in the words of the listing. The bytes that a computation has are in the text: `eax*32` loses what does not
 * fit in 4 bytes, and `u32(eax*32)` is the same one inside of something with 8.
 */
export class Expressions {
  /** The parameters of the function without a name, and what each call gives back. */
  private readonly names = new Map<Node, string>();
  /** The values that the code keeps on the stack from a register that only has some of their bytes. */
  private readonly cutOnStack = new Set<Node>();

  /** `operands`: what the operand of an instruction means, such as `it->ai_family` or `&hints`. `calls`: the name of what each one calls. `parameters`: the registers of the arguments. */
  constructor(
    private readonly open: OpenImage, private readonly flow: ValueFlow, private readonly history: History,
    private readonly operands: ReadonlyMap<Address, string>, calls: ReadonlyMap<Address, string>, parameters: readonly Register[],
  ) {
    parameters.forEach((register, i) => this.names.set(flow.start[register]!, `arg${i + 1}`));
    for (const [at, { instruction: { operation } }] of flow.steps) {
      if ((operation.kind !== "store" && operation.kind !== "push") || operation.from === null) continue;
      const registers = history.before.get(at)!;
      if (this.taken(operation.from, registers).width < WORD) this.cutOnStack.add(registers.nodes[operation.from]!);
    }
    const places = Map.groupBy(calls, ([, name]) => name);
    for (const [at, name] of calls) {
      const result = flow.calls.get(at)?.result;
      // The end of the address says which one it is.
      if (result) this.names.set(result, `${name}()${places.get(name)!.length > 1 ? `@${at.toString(16).slice(-4)}` : ""}`);
    }
  }

  /** What a register has before the instruction at `from`, for a text in the row of the one at `at`. null: there is no short text. */
  ofRegister(register: Register, at: Address, width: number, from = at): Expression | null {
    return this.inRegister(register, this.history.before.get(from)!, { now: this.history.before.get(at)!, width, depth: 0 });
  }

  /** The place in memory that the instruction at `from` reads or writes, as in `it->ai_family` or `u8[rbx + 1]`. */
  ofMemory(from: Address, at: Address): Expression | null {
    return this.memory(from, "u", { now: this.history.before.get(at)!, width: WORD, depth: 0 });
  }

  ofValue(node: Node, at: Address, width: number): Expression | null {
    return this.of(node, { now: this.history.before.get(at)!, width, depth: 0 });
  }

  /** The code put a value in the register after the last call, on all the paths. */
  isPrepared(register: Register, at: Address): boolean {
    const writer = this.history.before.get(at)!.writtenBy[register];
    return writer != null && this.flow.steps.get(writer)!.instruction.flow.kind !== "call";
  }

  isWrittenBy(register: Register, at: Address, writer: Address): boolean {
    return this.history.before.get(at)!.writtenBy[register] === writer;
  }

  /** The register itself. null: at `at` it has something else than at `from`. */
  nameOf(register: Register, from: Address, at: Address, width: number): string | null {
    return this.history.before.get(from)!.nodes[register] === this.history.before.get(at)!.nodes[register] ? nameIn(register, width) : null;
  }

  /** How many bytes of a register can be something else than 0. 8 when nothing says it. */
  widthOfRegister(register: Register, at: Address): number {
    const registers = this.history.before.get(at)!;
    const { width, signTo } = this.taken(register, registers);
    return Math.min(signTo ?? (width || WORD), this.widthOf(registers.nodes[register]!));
  }

  private inRegister(register: Register, from: Registers, place: Place): Expression | null {
    const { now, width, depth } = place;
    const node = from.nodes[register]!;
    const writer = from.writtenBy[register];
    const operand = writer && this.flow.steps.get(writer)!.instruction.operation.kind === "address" ? this.operands.get(writer) : undefined;
    if (operand !== undefined) return named(operand); // the name of the variable is there, and not in the value
    const read = node.source.kind === "oneOf" && node.name === null ? this.lastRead(register, from) : null;
    if (read) return read;
    const taken = this.taken(register, from);
    const own = this.widthOf(node);
    // A function that gives back an `int` has a sign in C too.
    const isExtended = taken.signTo !== null && taken.width < width && (taken.width < own || (node.claims.length === 0 && !node.declared));
    if (taken.width >= Math.min(width, own) && !isExtended) return this.of(node, place);
    const text = taken.width === 0 ? null : this.of(node, { now, width: Math.max(taken.width, 4), depth: depth + 1 });
    // `var_20` is the place, for any number of bytes.
    if (text !== null && node.source.kind === "stackSlot" && !isExtended && this.hasAnyWidth(node)) return text;
    if (text !== null) return takeBits(text, taken.width * 8, isExtended);
    return now.nodes[register] === node && now.writtenBy[register] === from.writtenBy[register] ? named(nameIn(register, width)) : null;
  }

  /** The place that the register was read from last, when several paths put something there. */
  private lastRead(register: Register, { writtenBy }: Registers): Expression | null {
    const at = writtenBy[register];
    const operation = at ? this.flow.steps.get(at)!.instruction.operation : null;
    const operand = operation?.kind === "load" ? this.operands.get(at!) : undefined;
    return operand === undefined ? null : named(operand);
  }

  private of(node: Node, { now, width, depth }: Place): Expression | null {
    const own = this.widthOf(node);
    const made = Math.min(width, Math.max(own, 4));
    const found = this.long(node, { now, width: made, depth });
    const inOne = found === null || depth > 0 || expressionText(found).length > MAX_LENGTH ? this.registerWith(node, now, width) : null;
    if (found === null || expressionText(found).length > MAX_LENGTH) return inOne;
    if (isComputed(found)) return inOne ?? (made < width ? takeBits(found, made * 8, false) : found);
    return found.kind === "number" || own <= width || this.hasAnyWidth(node) ? found : takeBits(found, width * 8, false);
  }

  private registerWith(node: Node, now: Registers, width: number): Expression | null {
    const register = now.nodes.findIndex((each, i) => each === node && this.hasAll(i, now, Math.min(width, this.widthOf(node)), width));
    return register < 0 ? null : named(nameIn(register, width));
  }

  private hasAll(register: Register, now: Registers, own: number, width: number): boolean {
    const taken = this.taken(register, now);
    return taken.width >= own && (taken.signTo === null || taken.width >= width);
  }

  /**
   * A copy such as `movzx edi, cl` only takes some bytes, and so does a read of the stack. For the flow it is the same value, also
   * after more copies.
   */
  private taken(register: Register, { nodes, writtenBy }: Registers, copies = 0): Taken {
    const node = nodes[register]!;
    const at = writtenBy[register] ?? null;
    if (at === null) return this.flow.start[register] === node || !this.isFromElsewhere(node) ? ALL : NOT_KNOWN;
    if (this.history.madeBy.get(node)?.at === at) return ALL;
    const { operation } = this.flow.steps.get(at)!.instruction;
    if (operation.kind !== "copy") {
      if (this.cutOnStack.has(node)) return NOT_KNOWN;
      return operation.kind === "load" ? { width: operation.width, signTo: operation.signTo } : ALL;
    }
    if (copies === MAX_COPIES) return NOT_KNOWN;
    const { width, signTo } = operation;
    const before = this.taken(operation.from, this.history.before.get(at)!, copies + 1);
    if (width <= before.width || before.width === 0) return before.width === 0 ? NOT_KNOWN : { width, signTo };
    return { width: before.width, signTo: before.signTo === null ? null : width <= before.signTo ? signTo ?? width : before.signTo };
  }

  /** The paths to a place can copy one value in different ways. */
  private isFromElsewhere(node: Node): boolean {
    return this.history.madeBy.has(node) || this.names.has(node) || node.source.kind === "stackSlot" || this.flow.start.includes(node);
  }

  private long(node: Node, place: Place): Expression | null {
    if (place.depth > MAX_DEPTH) return null;
    if (node.name) return named(node.name);
    const number = this.numberOf(node);
    if (number !== null) return { kind: "number", value: number };
    const name = this.names.get(node);
    if (name) return named(name);
    const { source } = node;
    const made = this.history.madeBy.get(node);
    switch (source.kind) {
      case "globalAddress": {
        const instruction = made && this.flow.steps.get(made.at)!.instruction;
        const isNumber = instruction?.operation.kind === "address" && instruction.memory === null;
        return named(this.addressText(isNumber ? describeAddress(this.open, source.at) : describePointer(this.open, source.at)));
      }
      case "stackSlot": return named(nameOfPlace(source.offset, this.flow.saved));
      case "stackAddress": return named(`&${nameOfPlace(source.offset, this.flow.saved)}`);
      case "global": case "load": {
        const operation = made && this.flow.steps.get(made.at)!.instruction.operation;
        return operation?.kind === "load" ? this.memory(made!.at, operation.signTo === null ? "u" : "i", place) : null;
      }
      case "times": case "address": {
        const operand = made && this.operands.get(made.at);
        if (operand !== undefined) return named(operand);
        return made ? this.computed(made.at, place) ?? this.addressOf(made.at, place) : null;
      }
      case "unknown": {
        const operation = made && this.flow.steps.get(made.at)!.instruction.operation;
        const operand = operation?.kind === "load" ? this.operands.get(made!.at) : undefined;
        if (operand !== undefined) return named(operand);
        return made ? this.computed(made.at, place) : null;
      }
      case "oneOf": return null;
    }
  }

  private computed(at: Address, place: Place): Expression | null {
    const { arithmetic } = this.flow.steps.get(at)!.instruction;
    // A shift to the right brings down the bytes above, so it needs all that the instruction has.
    if (!arithmetic || arithmetic.width < 4 || (arithmetic.operator === "shiftRight" && arithmetic.width > place.width)) return null;
    const [left, right] = [this.side(arithmetic.left, at, place), this.side(arithmetic.right, at, place)];
    if (!left || !right || (this.isReadTwice(arithmetic.left, arithmetic.right, at) && expressionText(left) === expressionText(right))) return null;
    return computeExpression(arithmetic.operator, left, right);
  }

  /** With one text for two values, `u8[rbx] - u8[rbx]` would be 0. */
  private isReadTwice(left: Side, right: Side, at: Address): boolean {
    const { nodes } = this.history.before.get(at)!;
    return left.kind !== "number" && right.kind !== "number" && !(left.kind === "register" && right.kind === "register" && nodes[left.register] === nodes[right.register]);
  }

  private side(side: Side, at: Address, { now, width, depth }: Place): Expression | null {
    switch (side.kind) {
      case "number": return { kind: "number", value: side.value };
      case "memory": return this.memory(at, "u", { now, width, depth: depth + 1 });
      case "register": return this.inRegister(side.register, this.history.before.get(at)!, { now, width, depth: depth + 1 });
    }
  }

  private memory(at: Address, letter: "u" | "i", place: Place): Expression | null {
    const operand = this.operands.get(at);
    if (operand !== undefined) return named(operand);
    const { instruction: { memory, access, operation } } = this.flow.steps.get(at)!;
    const inMemory = (width: number, text: string): Expression => ({ kind: "bits", isSigned: letter === "i", bits: width * 8, inside: `[${text}]` });
    if (memory !== null) {
      const reference = describePointer(this.open, memory);
      if (reference.kind === "import") return named(`${reference.import.kind === "function" ? "" : "&"}${reference.import.sourceName}`);
      if (reference.kind === "symbol" || reference.kind === "inside") return named(reference.name);
      return operation.kind === "load" ? inMemory(operation.width, `0x${memory.toString(16)}`) : null;
    }
    const address = access && this.addressOf(at, { ...place, width: WORD });
    if (!address) return null;
    const text = expressionText(address);
    return /^&[\w.]+$/.test(text) ? named(text.slice(1)) : inMemory(access.width, text);
  }

  /** The address that the operand of an instruction means, such as `rbx + rax*8 + 0x10`. */
  private addressOf(at: Address, { now, width, depth }: Place): Expression | null {
    const { access, operation } = this.flow.steps.get(at)!.instruction;
    const operand = access ?? (operation.kind === "address" ? operation.of : null);
    if (!operand) return null;
    const from = this.history.before.get(at)!;
    const next = { now, width, depth: depth + 1 };
    const { base, index, scale, displacement } = operand;
    const onStack = base === null ? null : offsetOf(from.nodes[base]!);
    const start = onStack !== null ? named(`&${nameOfPlace(onStack + Number(displacement), this.flow.saved)}`) : base === null ? { kind: "number", value: 0n } as const : this.inRegister(base, from, next);
    const times = index === null ? null : this.inRegister(index, from, next);
    if (start === null || (index !== null && times === null)) return null;
    const sum = times === null ? start : addExpressions(start, multiply(times, BigInt(scale)));
    return onStack !== null ? sum : addExpressions(sum, { kind: "number", value: displacement });
  }

  private addressText(reference: PlaceReference): string {
    switch (reference.kind) {
      case "symbol": case "inside": return `&${reference.name}`;
      case "import": return reference.import.sourceName;
      case "string": return JSON.stringify(reference.text.length > MAX_STRING ? `${reference.text.slice(0, MAX_STRING)}...` : reference.text);
      case "function": case "address": case "switch": return referenceText(reference);
    }
  }

  /** The number that an instruction puts in a register, as `mov esi, 1` and `xor eax, eax` do. */
  private numberOf(node: Node): bigint | null {
    const made = this.history.madeBy.get(node);
    const { operation, arithmetic } = (made && this.flow.steps.get(made.at)!.instruction) ?? {};
    if (operation?.kind === "address" && operation.of.base === null && operation.of.index === null) {
      if (node.source.kind === "unknown") return operation.of.displacement;
      // `malloc(0x500000)`: a plain number can be inside of a large variable by chance.
      const { instruction } = this.flow.steps.get(made!.at)!;
      return instruction.memory === null && numberReference(instruction, this.open.code, this.open.memory) === null ? operation.of.displacement : null;
    }
    const { left, right, operator } = arithmetic ?? {};
    return (operator === "xor" || operator === "subtract") && arithmetic!.width >= 4 && left!.kind === "register" && right!.kind === "register" && left!.register === right!.register ? 0n : null;
  }

  private widthOf(node: Node): number {
    if (this.numberOf(node) !== null) return 1;
    const made = this.history.madeBy.get(node);
    const { operation, arithmetic } = (made && !this.names.has(node) && this.flow.steps.get(made.at)!.instruction) || {};
    if (operation?.kind === "load") return operation.signTo ?? operation.width;
    if (arithmetic) return arithmetic.width < 4 ? WORD : arithmetic.width; // `add al, 1` keeps the other bytes
    const claimed = node.claims[0] ?? node.declared;
    return (claimed && sizeOfTyped(claimed)) ?? WORD;
  }

  /** Nothing says how many bytes it has, so it has the ones that the code uses. */
  private hasAnyWidth(node: Node): boolean {
    return node.claims.length === 0 && !node.declared && (this.names.has(node) || node.source.kind === "stackSlot" || this.flow.start.includes(node));
  }
}
