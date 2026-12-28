import type { Instruction, Register } from "../../decoder/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Call, CodeFunction } from "../discovery/function.ts";
import { indexedReference } from "../discovery/numberReference.ts";
import type { OpenImage } from "../openImage.ts";
import type { Signature } from "../signatures/signatures.ts";
import { argumentsOf, type Convention, conventionAt, isStackProbe, type Placed, STACK_PROBE } from "./convention.ts";
import { type Origin, originOf } from "./evidence.ts";
import { inOrderOfRun, readGraph } from "./graph.ts";
import { createNode, type Node, offsetOf, readGlobal, type Source } from "./node.ts";
import { registersRead } from "../code/registersRead.ts";
import { RETURN_ADDRESS, stackRuleAt } from "./stackRule.ts";
import { isShared, type SharedStack } from "./sharedStack.ts";
import { isSameState, mergeStates, RBP, REGISTERS, RSP, slotOf, stackAfter, type State } from "./state.ts";
import { pointedBy, sizeOfTyped } from "./typed.ts";
import type { History, Step, ValueFlow } from "./valueFlow.ts";

/** Real functions need 5 or less. */
const MAX_ROUNDS = 20;

/** One look at the code of a function. `followValues` says how many it needs. */
export class Follower {
  private readonly steps = new Map<Address, Step>();
  /** By the place that makes them, so that a second look at the same code gives the same ones. */
  private readonly nodes = new Map<string, Node>();
  private readonly stackAddresses = new Map<number, Node>();
  /** By the place of the call. */
  private readonly signatures = new Map<Address, { signature: Signature; origin: Origin }>();
  /** By the place of the call. When nothing says which function it calls, that one is like this one. */
  private readonly conventions = new Map<Address, Convention>();
  private readonly convention: Convention;
  private frame: number | null = null;
  private start: readonly Node[] = [];
  private readonly calls = new Map<Address, { registers: readonly Node[]; result: Node | null }>();
  private readonly results = new Map<Address, Node>();
  private readonly read = new Set<Node>();
  private readonly kept = new Set<Node>();
  private readonly saved = new Map<number, Register>();
  private readonly beforeCall = new Map<Node, Node>();

  constructor(private readonly open: OpenImage, private readonly entry: CodeFunction, calls: readonly Call[], private readonly shared: SharedStack | null = null, private readonly history: History | null = null) {
    this.convention = conventionAt(open, entry.address);
    for (const { from, to } of calls) {
      const signature = to.kind === "function" ? open.signatures.at(to.address) : to.kind === "import" ? open.signatures.ofImport(to.import) : null;
      const start = to.kind === "function" ? open.functions.realStart(to.address) : from;
      if (to.kind === "function" || to.kind === "import") this.conventions.set(from, conventionAt(open, to.kind === "function" ? start : null));
      const imported = to.kind === "import" ? to.import : open.functions.importAt(start);
      if (signature) this.signatures.set(from, { signature, origin: originOf(signature, imported?.slots[0] ?? start) });
    }
  }

  run(): Omit<ValueFlow, "called"> {
    const blocks = readGraph(this.open.code, this.open.functions, this.entry);
    const order = inOrderOfRun(blocks, this.entry.address);
    const places = new Map(order.map((block, place) => [block, place]));
    const after: (State | undefined)[] = [];
    let waiting = new Set(order);
    for (let round = 0; round < MAX_ROUNDS && waiting.size > 0; round++) {
      const changed = new Set<number>();
      for (const i of order) {
        const { first, before, throwing, instructions } = blocks[i]!;
        if (!waiting.has(i) && ![...before, ...throwing].some((block) => changed.has(block))) continue;
        const states = before.flatMap((block) => after[block] ?? []);
        for (const block of throwing) if (after[block]) states.push(this.atLandingPad(first, blocks[block]!.instructions.at(-1)!.address, after[block]));
        if (first === this.entry.address) states.unshift(this.atStart());
        const state = states.length === 0 ? this.withoutPast(first) : mergeStates(states, (place, values) => this.join(`${first} ${place}`, values));
        if (offsetOf(state.registers[RSP]!) === null) state.registers[RSP] = this.stackInFile(first) ?? state.registers[RSP]!;
        for (const [i, { address, instruction }] of instructions.entries()) this.apply(state, address, instruction, instructions[i + 1]?.instruction);
        if (!after[i] || !isSameState(after[i], state)) changed.add(i);
        after[i] = state;
      }
      // The blocks at the start of a loop were done before what goes back to them.
      waiting = new Set(order.filter((i, place) => [...blocks[i]!.before, ...blocks[i]!.throwing].some((block) => changed.has(block) && places.get(block)! >= place)));
    }
    for (const [at, step] of this.steps) for (const { type, value } of step.arguments) if (type) value.claims.push({ ...type, origin: this.signatures.get(at)!.origin });
    const { steps, nodes, stackAddresses, frame, start, read, kept, calls, beforeCall, results, saved } = this;
    const claimedPlaces = new Map([...stackAddresses].filter(([, { claims }]) => claims.length > 0));
    return { steps, nodes: [...nodes.values()], stackAddresses, claimedPlaces, frame, start, read, kept, calls, beforeCall, results, saved, isSettled: waiting.size === 0 };
  }

  private atStart(): State {
    const { address } = this.entry;
    const state = this.withoutPast(address);
    // The linker describes its stubs with an expression, and they start as any function.
    if (!stackRuleAt(this.open.unwindInfo, address)) state.registers[RSP] = this.stackAddress(0);
    this.start = [...state.registers];
    const signature = this.open.signatures.at(this.entry.address);
    for (const { place, name, type } of signature ? argumentsOf(this.convention, signature) : []) {
      const node = "register" in place ? state.registers[place.register]! : this.readSlot(state, RETURN_ADDRESS + place.stack, `${address} argument ${place.stack}`);
      node.name = name;
      node.declared = type && { ...type, origin: originOf(signature!, this.entry.address) };
    }
    return state;
  }

  /** The state where nothing comes from other code, such as after an exception. The file still says where the stack is. */
  private withoutPast(at: Address): State {
    const registers = Array.from({ length: REGISTERS }, (_, register) => this.node(`${at} start ${register}`));
    const rule = stackRuleAt(this.open.unwindInfo, at);
    if (rule) registers[rule.register] = this.stackAddress(rule.offset);
    return { registers, writtenBy: Array.from({ length: REGISTERS }, () => null), stack: new Map() };
  }

  /** A function with a large frame can move `rsp` in a loop, one page each time, or by a register. The code does not say where it ends, and the file can. */
  private stackInFile(at: bigint): Node | null {
    const rule = stackRuleAt(this.open.unwindInfo, at);
    // In the parts of old versions of glibc the rules are not true, and `rsp` would be above the return address.
    return rule?.register === RSP && rule.offset <= 0 ? this.stackAddress(rule.offset) : null;
  }

  /** The program goes on there with the registers that a call keeps, and with the exception in `rax`. */
  private atLandingPad(pad: Address, call: Address, after: State): State {
    const { registers, writtenBy } = this.withoutPast(pad);
    const top = offsetOf(after.registers[RSP]!);
    const taken = Number(this.open.unwindInfo.frameAt(call)?.argumentsSize ?? 0n);
    for (let register = 0; register < REGISTERS; register++) {
      if (this.convention.changedByCalls.includes(register) || offsetOf(registers[register]!) !== null) continue;
      registers[register] = register === RSP && top !== null ? this.stackAddress(top + taken) : after.registers[register]!;
      writtenBy[register] = after.writtenBy[register]!;
    }
    return { registers, writtenBy, stack: new Map(after.stack) };
  }

  /** `next`: undefined at the end of a block. */
  private apply(state: State, address: Address, instruction: Instruction, next: Instruction | undefined): void {
    const { operation, access, writes, flow } = instruction;
    const operand = access ?? (operation.kind === "address" ? operation.of : null);
    const { signature, origin } = this.signatures.get(address) ?? {};
    const convention = next && flow.kind === "call" && isStackProbe(this.open, next) ? STACK_PROBE : this.conventions.get(address) ?? this.convention;
    const step: Step = {
      instruction, base: operand && operand.base !== null ? state.registers[operand.base]! : null, index: operand && operand.index !== null ? state.registers[operand.index]! : null,
      stack: state.registers[RSP]!, frame: state.registers[RBP]!,
      arguments: signature ? this.argumentsAt(state, argumentsOf(convention, signature)) : [],
    };
    this.steps.set(address, step);
    this.history?.before.set(address, { nodes: [...state.registers], writtenBy: [...state.writtenBy] });
    const isKept = operation.kind === "store" && operation.from !== null && slotOf(state, operation.at) !== null;
    if (isKept) this.kept.add(state.registers[operation.from!]!);
    for (const register of registersRead(isKept ? { ...operation, from: null } : operation, operand)) this.read.add(state.registers[register]!);
    const { result: own } = this.convention;
    if (flow.kind === "return") own !== null && this.results.set(address, state.registers[own]!);
    else if (flow.kind !== "next") this.calls.set(address, { registers: [...state.registers], result: null });

    const result = this.resultOf(state, address, step);
    const movedStack = (writes >> RSP) & 1 ? this.moveStack(state, address, instruction) : null;
    const write = (register: Register, node: Node) => {
      state.registers[register] = node;
      state.writtenBy[register] = address;
      const isRead = node.source.kind === "unknown" && this.nodes.get(`${address} slot`) === node; // from a place that others can write
      if (isRead || this.nodes.get(`${address} ${register}`) === node) this.history?.madeBy.set(node, { at: address, register });
    };
    if (flow.kind === "call") {
      this.forgetWhatCallsWrite(state, step);
      for (const register of convention.changedByCalls) {
        const after = this.node(`${address} ${register}`);
        this.beforeCall.set(after, state.registers[register]!);
        write(register, after);
      }
      if (convention.result !== null) this.calls.get(address)!.result = state.registers[convention.result]!;
      for (const { place, type } of signature ? convention.layout(signature).results : []) {
        if ("register" in place && type) state.registers[place.register]!.claims = [{ ...type, origin: origin! }];
      }
      return;
    }
    for (let register = 0; writes >> register; register++) {
      if ((writes >> register) & 1 && register !== RSP && register !== result?.register) write(register, this.node(`${address} ${register}`));
    }
    if (movedStack) state.registers[RSP] = movedStack;
    if (result) write(result.register, result.node);
    if (operation.kind === "store" || operation.kind === "push") {
      const slot = operation.kind === "push" ? offsetOf(state.registers[RSP]!) : slotOf(state, operation.at);
      const value = operation.from === null ? null : state.registers[operation.from]!;
      if (slot === null) return;
      state.stack.set(slot, { value: value ?? this.node(`${address} stored`), writtenBy: address });
      if (value && value === this.start[operation.from!] && offsetOf(value) === null && !this.convention.changedByCalls.includes(operation.from!)) this.saved.set(slot, operation.from!);
    }
  }

  /** The ones on the stack start where `rsp` is before the call. What the code did not write there itself is not one. */
  private argumentsAt({ registers, writtenBy, stack }: State, all: readonly Placed[]): Step["arguments"] {
    const top = offsetOf(registers[RSP]!);
    return all.flatMap((argument) => {
      const { place } = argument;
      if ("register" in place) return { ...argument, value: registers[place.register]!, writtenBy: writtenBy[place.register]! };
      const stored = top === null ? undefined : stack.get(top + place.stack);
      return stored ? { ...argument, ...stored } : [];
    });
  }

  /** The value that an instruction puts in a register, when its operation says which one. */
  private resultOf(state: State, address: Address, step: Step): { register: Register; node: Node } | null {
    const { operation, memory } = step.instruction;
    const made = (register: Register, source: Source) => ({ register, node: this.node(`${address} ${register}`, source) });
    switch (operation.kind) {
      case "copy": {
        const node = state.registers[operation.from]!;
        if (operation.to === RBP && offsetOf(node) !== null) this.frame ??= offsetOf(node);
        return operation.to === RSP ? null : { register: operation.to, node };
      }
      case "load": {
        const { to, from, width } = operation;
        if (from.base === null) {
          if (memory !== null) return made(to, readGlobal(this.open, memory, width));
          const table = indexedReference(step.instruction, this.open.code, this.open.memory);
          return table === null ? null : made(to, { kind: "load", base: this.node(`${address} table`, { kind: "globalAddress", at: table }), offset: 0, index: step.index, scaled: from.scale, width });
        }
        const slot = slotOf(state, from);
        if (slot !== null) return { register: to, node: this.readSlot(state, slot, `${address} slot`) };
        return made(to, { kind: "load", base: state.registers[from.base]!, offset: Number(from.displacement), index: step.index, scaled: from.index === null ? null : from.scale, width });
      }
      case "address": {
        const { to, of } = operation;
        if (of.base === null) {
          const at = memory ?? (this.open.image.fixedAddress && of.index === null ? of.displacement as Address : null);
          if (at === null) return step.index && of.displacement === 0n ? made(to, { kind: "times", of: step.index, by: BigInt(of.scale) }) : null;
          return made(to, { kind: "globalAddress", at });
        }
        const slot = slotOf(state, of);
        if (slot !== null) return { register: to, node: this.stackAddress(slot) };
        return made(to, { kind: "address", base: state.registers[of.base]!, offset: Number(of.displacement), index: step.index, scaled: of.index === null ? null : of.scale });
      }
      case "addNumber": {
        if (operation.register === RSP) return null;
        const base = state.registers[operation.register]!;
        const slot = offsetOf(base);
        if (slot !== null) return { register: operation.register, node: this.stackAddress(slot + Number(operation.number)) };
        return made(operation.register, { kind: "address", base, offset: Number(operation.number), index: null, scaled: null });
      }
      case "add": return offsetOf(state.registers[operation.to]!) !== null ? null : made(operation.to, { kind: "address", base: state.registers[operation.to]!, offset: 0, index: state.registers[operation.from]!, scaled: 1 });
      case "multiply": return made(operation.to, { kind: "times", of: state.registers[operation.from]!, by: operation.by });
      case "pop": {
        const slot = offsetOf(state.registers[RSP]!);
        return slot === null || operation.register === RSP ? null : { register: operation.register, node: this.readSlot(state, slot, `${address} slot`) };
      }
      case "leave": {
        const frame = offsetOf(state.registers[RBP]!);
        return frame === null ? null : { register: RBP, node: this.readSlot(state, frame, `${address} slot`) };
      }
      default: return null;
    }
  }

  /** The value of rsp after an instruction that changes it. */
  private moveStack(state: State, address: Address, { operation, size }: Instruction): Node {
    if (operation.kind === "copy") return state.registers[operation.from]!;
    const offset = stackAfter(state, operation);
    return offset === null ? this.stackInFile(address + BigInt(size)) ?? this.node(`${address} rsp`) : this.stackAddress(offset);
  }

  /** A call can write where one of its arguments points. */
  private forgetWhatCallsWrite(state: State, { arguments: all }: Step): void {
    for (const { type, value } of all) {
      const from = offsetOf(value);
      if (from === null) continue;
      const target = type && pointedBy(type);
      const end = from + ((target && sizeOfTyped(target)) ?? 8);
      for (const offset of state.stack.keys()) if (offset >= from && offset < end) state.stack.delete(offset);
    }
  }

  /** `key`: of the node, when the code did not write the place itself. */
  private readSlot(state: State, offset: number, key: string): Node {
    if (this.shared && isShared(this.shared, offset)) return this.node(key);
    let stored = state.stack.get(offset);
    if (!stored) state.stack.set(offset, stored = { value: this.node(key, { kind: "stackSlot", offset }), writtenBy: null });
    stored.value.slot ??= offset;
    return stored.value;
  }

  private stackAddress(offset: number): Node {
    let node = this.stackAddresses.get(offset);
    if (!node) this.stackAddresses.set(offset, node = createNode({ kind: "stackAddress", offset }));
    return node;
  }

  /**
   * The value at a place where paths with different ones meet. In a loop, one of them can be this same value.
   * A place that had several keeps its own value, because two loops could go on changing each other.
   */
  private join(place: string, all: readonly Node[]): Node {
    const known = this.nodes.get(place);
    const values = new Set(all.filter((other) => other !== known));
    return !known && values.size === 1 ? all[0]! : this.node(place, { kind: "oneOf", values });
  }

  private node(key: string, source: Source = { kind: "unknown" }): Node {
    let node = this.nodes.get(key);
    if (!node) this.nodes.set(key, node = createNode(source));
    node.source = source;
    return node;
  }
}
