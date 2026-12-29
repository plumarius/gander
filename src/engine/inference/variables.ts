import type { Register } from "../../decoder/index.ts";
import type { DebugFunction, DebugVariable, Place, TypeTable } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import { offsetOf } from "./node.ts";
import { RETURN_ADDRESS } from "./stackRule.ts";
import { partAt, type Typed, type Width } from "./typed.ts";
import type { ValueFlow } from "./valueFlow.ts";

/** The numbers of `Register`, by the names in the debug information. */
const NAMES = ["rax", "rcx", "rdx", "rbx", "rsp", "rbp", "rsi", "rdi", "r8", "r9", "r10", "r11", "r12", "r13", "r14", "r15"];

/** null: it is not a general register. */
export function registerOf(name: string): Register | null {
  const register = NAMES.indexOf(name);
  return register < 0 ? null : register;
}

export const nameOfRegister = (register: Register) => NAMES[register]!;

/** Finds the variables of a function by where the code keeps them. */
export class LocalVariables {
  private readonly all: readonly DebugVariable[];
  private usual: { offset: number | null } | undefined;

  constructor(debug: DebugFunction | undefined, private readonly types: TypeTable, private readonly flow: Pick<ValueFlow, "frame" | "steps">) {
    this.all = debug ? [...debug.parameters, ...debug.results, ...debug.locals] : [];
  }

  inRegister(register: Register, at: Address): DebugVariable | null {
    const isThere = (place: Place) => place.kind === "register" && registerOf(place.register) === register;
    return this.all.find(({ places }) => places.some(({ range, place }) => isThere(place) && (!range || (at >= range.start && at < range.end)))) ?? null;
  }

  typeOf({ type: id }: DebugVariable): Typed | null {
    return id === null ? null : { types: this.types, id };
  }

  /**
   * The variable that has the byte of the stack at an offset, where it starts, and the type of the part there.
   * Without `at`, anywhere in the function. null: also when several have it, because variables of different
   * blocks can use the same place.
   */
  onStack(offset: number, at: Address | null = null, width: Width = "address"): { variable: DebugVariable; start: number; path: string; type: Typed; isOneOfSeveral?: true } | null {
    const all = this.all.flatMap((variable) => variable.places.flatMap(({ range, place }) => {
      const start = this.offsetOf(place, range);
      if (start === null || variable.type === null || (at !== null && range && (at < range.start || at >= range.end))) return [];
      const part = partAt({ types: this.types, id: variable.type }, offset - start, width);
      return part ? { variable, start, ...part } : [];
    }));
    // The compiler can move an instruction out of the block, so the block only helps to choose.
    const inBlock = at === null ? [] : all.filter(({ variable: { scope } }) => !scope || scope.some(({ start, end }) => at >= start && at < end));
    const found = inBlock.length > 0 ? inBlock : all;
    return found.every(({ variable }) => variable === found[0]!.variable) ? found[0] ?? null : null;
  }

  private offsetOf(place: Place, range: { start: Address } | null): number | null {
    if (place.kind === "callFrame") return Number(place.offset) + RETURN_ADDRESS;
    if (place.kind !== "memory") return null;
    const step = range && this.flow.steps.get(range.start);
    const start = place.register === "rbp" ? this.flow.frame : place.register !== "rsp" ? null : step ? offsetOf(step.stack) : range ? null : this.usualStack;
    return start === null ? null : start + Number(place.offset);
  }

  /** Where `rsp` is in most of the code. A variable with only one place counts from there, and not from where `rsp` is at the start. */
  private get usualStack(): number | null {
    return (this.usual ??= { offset: mostCommon([...this.flow.steps.values()].flatMap(({ stack }) => offsetOf(stack) ?? [])) }).offset;
  }
}

function mostCommon(all: readonly number[]): number | null {
  const groups = [...Map.groupBy(all, (each) => each).values()];
  return groups.sort((a, b) => b.length - a.length)[0]?.[0] ?? null;
}

/** The name of the part of a register that an instruction with so many bytes uses, such as `eax` and `r8d`. */
export function nameIn(register: Register, width: number): string {
  const name = nameOfRegister(register);
  if (width > 4) return name;
  return register < 8 ? name.replace("r", "e") : `${name}d`;
}
