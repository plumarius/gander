import type { Instruction, Register } from "../../decoder/index.ts";
import type { Address } from "../../shared/index.ts";
import type { CallTarget, CodeFunction } from "../discovery/function.ts";
import type { OpenImage } from "../openImage.ts";
import { maskOf } from "../code/callRegisters.ts";
import { argumentsOf, conventionAt, isStackProbe, resultPlaceOf, STACK_PROBE } from "./convention.ts";
import { followCalls } from "./followValues.ts";
import { readGraph } from "./graph.ts";
import { offsetOf } from "./node.ts";
import { RETURN_ADDRESS } from "./stackRule.ts";
import { hasTooMuchCode } from "./tooMuchCode.ts";

/** On Linux, a function that needs it takes more arguments after the ones with a name. For those that `keepsOthers` finds, the bit is only a mark. */
const RAX = 1;
const WORD = 8;
/** How many calls to follow, for a function that only gives its arguments to another one. A third one finds few more, and takes longer. */
const MAX_DEPTH = 2;

/** What a function without a signature takes. */
export interface ParametersRead {
  /** The registers of its arguments. The code can leave some without a use, but not the last one. null: on Windows, one that it does not read can be in a vector register. */
  registers: readonly (Register | null)[];
  /** It takes more after the ones with a name, as printf does. The caller says in `al` how many of them are in vector registers, but on Windows it does not. */
  isVariadic: boolean;
}

/** Finds the registers that functions read before they write them. */
export class ParametersReader {
  /** By how many calls away the function is, because from far away the reader follows fewer of its own. */
  private readonly known = Array.from({ length: MAX_DEPTH + 1 }, () => new Map<Address, number>());

  constructor(private readonly open: OpenImage) {}

  /** null: its code is not in the file, or there is too much of it. In Go, all functions read the registers of all arguments, to keep them while the stack grows. */
  of(address: Address): ParametersRead | null {
    const start = this.open.functions.realStart(address);
    const entry = this.open.functions.at(start);
    const convention = conventionAt(this.open, start);
    if (entry?.kind !== "code" || hasTooMuchCode(entry) || convention.language === "Go") return null;
    const needed = this.neededBy(entry, 0);
    const last = convention.arguments.findLastIndex((register) => (needed >> register) & 1);
    const registers = convention.arguments.slice(0, last + 1);
    return { registers: convention.byPosition ? registers.map((register) => ((needed >> register) & 1 ? register : null)) : registers, isVariadic: (needed & RAX) !== 0 };
  }

  /** The registers that must have a value when the function starts, with one bit for each. */
  private neededBy(entry: CodeFunction, depth: number): number {
    const known = this.known[depth]!;
    const before = known.get(entry.address);
    if (before !== undefined) return before;
    known.set(entry.address, 0); // for a function that calls itself
    const calls = new Map(entry.calls.map(({ from, to }) => [from, this.neededByCall(to, depth)]));
    const convention = conventionAt(this.open, entry.address);
    const changed = maskOf(convention.changedByCalls);
    const blocks = readGraph(this.open.code, this.open.functions, entry);
    const atStart = blocks.map(() => 0);
    const atEnd = blocks.map(() => 0);
    const waiting = new Set(blocks.keys().toArray().reverse());
    for (const i of waiting) {
      waiting.delete(i);
      const { instructions, before } = blocks[i]!;
      const needed = instructions.reduceRight((after, { address, instruction }, i) => {
        const byCall = calls.get(address) ?? (instruction.flow.kind === "call" ? 0 : undefined);
        if (byCall === undefined) return (after & ~instruction.writes) | readsOf(instruction);
        const next = instructions[i + 1]?.instruction;
        if (next && isStackProbe(this.open, next)) return after & ~maskOf(STACK_PROBE.changedByCalls);
        // `je` to another function can also go on here.
        return (instruction.flow.kind === "conditionalJump" ? after : after & ~changed) | byCall | readsOf(instruction);
      }, atEnd[i]!);
      if (needed === atStart[i]) continue;
      atStart[i] = needed;
      for (const from of before) {
        atEnd[from]! |= needed;
        waiting.add(from);
      }
    }
    const read = atStart[blocks.findIndex(({ first }) => first === entry.address)] ?? 0;
    const found = this.keepsOthers(entry, read) ? read | RAX : convention.byPosition ? read & ~RAX : read;
    known.set(entry.address, found);
    return found;
  }

  /**
   * A function with `...` keeps the registers after the ones with a name in places that follow each other, and takes the address of
   * the first argument on the stack. On Windows that place is next to the ones of the registers, so it can take the first of those.
   */
  private keepsOthers(entry: CodeFunction, needed: number): boolean {
    const { arguments: registers, byPosition } = conventionAt(this.open, entry.address);
    if (!((needed >> registers.at(-1)!) & 1) || (!byPosition && needed & RAX)) return false; // most functions, and to follow the values takes longer
    const { steps, stackAddresses } = followCalls(this.open, entry).flow;
    const places = new Map<Register, number>();
    for (const { instruction: { operation }, base } of steps.values()) {
      if (operation.kind !== "store" || operation.from === null || operation.width !== WORD || operation.at.index !== null) continue;
      const start = base && offsetOf(base);
      if (start !== null && !places.has(operation.from)) places.set(operation.from, start + Number(operation.at.displacement));
    }
    const last = places.get(registers.at(-1)!);
    if (last === undefined) return false;
    const placeOf = (i: number) => last - WORD * (registers.length - 1 - i);
    const first = registers.findLastIndex((register, i) => places.get(register) !== placeOf(i)) + 1;
    if (!byPosition) return first > 0 && stackAddresses.has(RETURN_ADDRESS);
    return placeOf(0) === RETURN_ADDRESS && registers.some((_, i) => i > 0 && i >= first && stackAddresses.has(placeOf(i)));
  }

  private neededByCall(to: CallTarget, depth: number): number {
    const signature = to.kind === "function" ? this.open.signatures.at(to.address) : to.kind === "import" ? this.open.signatures.ofImport(to.import) : null;
    const start = to.kind === "function" ? this.open.functions.realStart(to.address) : null;
    if (signature) {
      const convention = conventionAt(this.open, start);
      const hidden = resultPlaceOf(signature, convention);
      return argumentsOf(convention, signature).reduce((all, { place }) => ("register" in place ? all | (1 << place.register) : all), hidden === null ? 0 : 1 << convention.arguments[hidden]!);
    }
    const entry = start === null ? undefined : this.open.functions.at(start);
    const needed = entry?.kind === "code" && depth < MAX_DEPTH && !hasTooMuchCode(entry) ? this.neededBy(entry, depth + 1) : 0;
    return needed & RAX ? 0 : needed; // one with `...` keeps all the registers, also those without an argument
  }
}

/** A push only keeps a register, or moves the stack. */
const readsOf = ({ reads, operation }: Instruction) => (operation.kind === "push" ? 0 : reads);
