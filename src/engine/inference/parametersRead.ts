import type { Instruction, Register } from "../../decoder/index.ts";
import type { Address } from "../../shared/index.ts";
import type { CallTarget, CodeFunction } from "../discovery/function.ts";
import type { OpenImage } from "../openImage.ts";
import { maskOf } from "../code/callRegisters.ts";
import { argumentsOf, conventionAt, isStackProbe, STACK_PROBE } from "./convention.ts";
import { readGraph } from "./graph.ts";
import { hasTooMuchCode } from "./tooMuchCode.ts";

const RAX = 1;
/** How many calls to follow, for a function that only gives its arguments to another one. A third one finds few more, and takes longer. */
const MAX_DEPTH = 2;

/** What a function without a signature takes. */
export interface ParametersRead {
  /** The registers of its arguments. The code can leave some without a use, but not the last one. null: on Windows, one that it does not read can be in a vector register. */
  registers: readonly (Register | null)[];
  /** It takes more after the ones with a name, as printf does. The caller says in `al` how many of them are in vector registers, but not on Windows. */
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
    if (convention.byPosition) return { registers: registers.map((register) => ((needed >> register) & 1 ? register : null)), isVariadic: false };
    return { registers, isVariadic: (needed & RAX) !== 0 };
  }

  /** The registers that must have a value when the function starts, with one bit for each. */
  private neededBy(entry: CodeFunction, depth: number): number {
    const known = this.known[depth]!;
    const before = known.get(entry.address);
    if (before !== undefined) return before;
    known.set(entry.address, 0); // for a function that calls itself
    const calls = new Map(entry.calls.map(({ from, to }) => [from, this.neededByCall(to, depth)]));
    const changed = maskOf(conventionAt(this.open, entry.address).changedByCalls);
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
    const found = atStart[blocks.findIndex(({ first }) => first === entry.address)] ?? 0;
    known.set(entry.address, found);
    return found;
  }

  private neededByCall(to: CallTarget, depth: number): number {
    const signature = to.kind === "function" ? this.open.signatures.at(to.address) : to.kind === "import" ? this.open.signatures.ofImport(to.import) : null;
    const start = to.kind === "function" ? this.open.functions.realStart(to.address) : null;
    if (signature) return argumentsOf(conventionAt(this.open, start), signature).reduce((all, { place }) => ("register" in place ? all | (1 << place.register) : all), 0);
    const entry = start === null ? undefined : this.open.functions.at(start);
    const needed = entry?.kind === "code" && depth < MAX_DEPTH && !hasTooMuchCode(entry) ? this.neededBy(entry, depth + 1) : 0;
    return needed & RAX ? 0 : needed; // one with `...` keeps all the registers, also those without an argument
  }
}

/** A push only keeps a register, or moves the stack. */
const readsOf = ({ reads, operation }: Instruction) => (operation.kind === "push" ? 0 : reads);
