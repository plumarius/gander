import type { Operand } from "../../decoder/index.ts";
import { type Address, address, hex } from "../../shared/index.ts";
import type { CodeFunction, SlotTarget } from "../discovery/function.ts";
import type { OpenImage } from "../openImage.ts";
import { canBeOfNext } from "../values/canBeOfNext.ts";
import { MAX_VALUES, type Node, plainValues } from "./node.ts";
import type { Step, ValueFlow } from "./valueFlow.ts";

/** What a call can reach when its address comes from a register or from memory. */
export interface Called {
  /** Without copies, in the order of the table when there is one. */
  targets: readonly SlotTarget[];
  /** Where the first address of the table is, as in `call [rax*8 + 0x5100]`. null: there is no table. */
  table: Address | null;
  /** They come from data that the program can change, so these are only the ones at the start of the program. */
  canChange: boolean;
  /** Nothing says where the table ends, so it can have more. */
  canHaveMore: boolean;
}

/** A table of a real program has fewer entries. */
const MAX_ENTRIES = 4096;
/** An index needs one or two multiplications. */
const MAX_FACTORS = 8;
const POINTER = 8n;
/** The names in a note. The command `function` gives them all. */
const MAX_NAMES = 4;

/** The calls and jumps without an address whose targets the values of the function say. */
export function findCalled(open: OpenImage, { steps, calls }: Pick<ValueFlow, "steps" | "calls">, entry: CodeFunction): Map<Address, Called> {
  const places = [...entry.calls.flatMap(({ from, to }) => (to.kind === "computed" ? from : [])), ...entry.computedJumps];
  return new Map(places.flatMap((from) => {
    const step = steps.get(from);
    const called = step && calledBy(open, step, calls.get(from)?.registers ?? []);
    return called ? [[from, called] as const] : [];
  }));
}

function calledBy(open: OpenImage, { instruction: { access, memory, operation }, base, index }: Step, registers: readonly Node[]): Called | null {
  if (access) return inMemory(open, pointsTo(open, { base, index, operand: access }));
  if (memory !== null) return inPlace(open, memory);
  if (operation.kind !== "jumpToRegister") return null;
  const values = plainValues(registers[operation.register]!);
  if (!values) return null;
  const found = values.map(({ source }): Called | null => {
    if (source.kind === "globalAddress") return only(functionAt(open, source.at));
    if (source.kind === "global") return source.width === 8 ? inPlace(open, source.at) : null;
    return source.kind === "load" && source.width === 8 ? inMemory(open, pointsTo(open, source)) : null;
  });
  return together(found);
}

const only = (target: SlotTarget | null): Called | null => target && { targets: [target], table: null, canChange: false, canHaveMore: false };

/** null: one of them is not known. */
function together(found: readonly (Called | null)[]): Called | null {
  if (found.length === 0 || found.includes(null)) return null;
  const all = found as Called[];
  return { targets: withoutCopies(all.flatMap(({ targets }) => targets)), table: all.find(({ table }) => table !== null)?.table ?? null, canChange: all.some(({ canChange }) => canChange), canHaveMore: all.some(({ canHaveMore }) => canHaveMore) };
}

/** Places in memory: one of `starts`, and from there also each `step` bytes. `origin`: the address that the code has as a number, which can be after the start. */
interface Places { starts: ReadonlySet<bigint>; step: bigint | null; origin: bigint }

/** null: something in the address is not known. */
export function pointsTo(open: OpenImage, from: { base: Node | null; index: Node | null } & ({ operand: Operand } | { offset: number; scaled: number | null })): Places | null {
  const { offset, scaled } = "operand" in from ? { offset: Number(from.operand.displacement), scaled: from.operand.index === null ? null : from.operand.scale } : from;
  const starts = new Set<bigint>();
  let step = 0n;
  let origin = 0n;
  let goesBack = false;
  let left = MAX_VALUES;
  const path = new Map<Node, bigint>();
  const follow = (base: Node | null, index: Node | null, scaled: number | null, distance: bigint): boolean => {
    // `[rdi + rax]` can have the address in either of the two.
    if (scaled === 1 && base && index && isAddress(index)) [base, index] = [index, base];
    if (scaled !== null) {
      const { times, plus } = partsOfIndex(index);
      step = gcd(step, BigInt(scaled) * times);
      distance += BigInt(scaled) * plus;
    }
    if (base === null) {
      if (!open.memory.fixedAddress) return false;
      return startAt(distance, distance);
    }
    return visit(base, distance);
  };
  const startAt = (from: bigint, at: bigint) => {
    origin = from;
    starts.add(at);
    return true;
  };
  const visit = (node: Node, distance: bigint): boolean => {
    const before = path.get(node);
    if (before !== undefined) {
      goesBack ||= distance < before;
      step = gcd(step, distance - before);
      return true;
    }
    if (left-- === 0) return false;
    const { source } = node;
    switch (source.kind) {
      case "globalAddress":
        return startAt(source.at, source.at + distance);
      case "address": return follow(source.base, source.index, source.scaled, distance + BigInt(source.offset));
      case "oneOf": {
        path.set(node, distance);
        const isKnown = [...source.values].every((value) => visit(value, distance));
        path.delete(node);
        return isKnown;
      }
      default: return false;
    }
  };
  if (!follow(from.base, from.index, scaled, BigInt(offset)) || starts.size === 0) return null;
  // Such a loop starts at the end of the table, and nothing says where the table starts.
  return goesBack ? null : { starts, step: step === 0n ? null : step, origin };
}

const isAddress = ({ source }: Node): boolean => source.kind === "globalAddress" || (source.kind === "address" && isAddress(source.base));

/** An index is a number that nothing says, `times` something, and `plus` something: 3 and 1 for `lea rax, [rax + rax*2 + 1]`. */
function partsOfIndex(index: Node | null, depth = 0): { times: bigint; plus: bigint } {
  const source = index?.source;
  const whole = { times: 1n, plus: 0n };
  if (depth === MAX_FACTORS) return whole; // in a loop, a value can be a multiple of itself
  if (source?.kind === "times") {
    const { times, plus } = partsOfIndex(source.of, depth + 1);
    return { times: source.by * times, plus: source.by * plus };
  }
  if (source?.kind !== "address" || (source.scaled !== null && source.base !== source.index)) return whole;
  const { times, plus } = partsOfIndex(source.base, depth + 1);
  const count = BigInt((source.scaled ?? 0) + 1);
  return { times: count * times, plus: count * plus + BigInt(source.offset) };
}

function gcd(a: bigint, b: bigint): bigint {
  if (b < 0n) b = -b;
  while (b) [a, b] = [b, a % b];
  return a;
}

function inMemory(open: OpenImage, places: Places | null): Called | null {
  if (!places) return null;
  const starts = [...places.starts].map((at) => address(BigInt.asUintN(64, at)));
  if (places.step === null) {
    return together(starts.map((at) => inPlace(open, at)));
  }
  if (starts.length !== 1 || places.step % POINTER !== 0n) return null;
  // For `table[i - 1]` the compiler can put an address before the table in the instruction.
  const origin = address(BigInt.asUintN(64, places.origin));
  if (canBeOfNext(open, origin)) return null;
  return readTable(open, firstFrom(origin, starts[0]!, places.step), places.step);
}

/** The first place of those each `step` bytes from `at` that is not before `start`. */
const firstFrom = (start: bigint, at: Address, step: bigint) => (start > at ? address(at + ((start - at + step - 1n) / step) * step) : at);

/** The functions in a table, up to the end of its variable, or to what is no address of a function when nothing says the end. null: it has something else. */
function readTable(open: OpenImage, at: Address, step: bigint): Called | null {
  const { functions, memory, names, variables } = open;
  const variable = variables.at(at) ?? names.sizedAt(at);
  const known = variable?.size ? { start: variable.address, end: variable.address + BigInt(variable.size) } : null;
  // The index can be negative, as in `(table + 4)[i]`.
  const table = known ? address(at - ((at - known.start) / step) * step) : at;
  const end = known?.end ?? functions.dataAfter(table);
  const found: SlotTarget[] = [];
  for (let i = 0n; i < MAX_ENTRIES; i++) {
    const place = address(table + i * step);
    if (end !== null && place >= end) break;
    const target = pointedFrom(open, place);
    if (target) found.push(target);
    // The program does not call the entries with zero.
    else if (!memory.isZero(place, Number(POINTER)) || memory.mappingOf(place) === null) {
      if (known) return null;
      break;
    }
  }
  // With only one, the step can also be wrong: nothing says where the table ends.
  if (found.length < (known ? 1 : 2)) return null;
  return { targets: withoutCopies(found), table, canChange: memory.canChange(table), canHaveMore: known === null };
}

/** The function whose address is at a fixed place, when the program starts. */
function inPlace(open: OpenImage, at: Address): Called | null {
  const target = pointedFrom(open, at);
  return target && { targets: [target], table: null, canChange: open.memory.canChange(at), canHaveMore: false };
}

/** What the system writes at a place, when it is an import or something that only the code uses. */
function inSlot({ functions }: OpenImage, at: Address): SlotTarget | null {
  const imported = functions.importInSlot(at);
  const own = functions.functionInSlot(at);
  return imported ? { kind: "import", import: imported } : own !== null ? { kind: "function", address: own } : null;
}

function pointedFrom(open: OpenImage, at: Address): SlotTarget | null {
  const slot = inSlot(open, at);
  if (slot) return slot;
  const to = open.memory.hasPointer(at) || open.memory.fixedAddress ? open.memory.readPointer(at) : null;
  return to === null ? null : functionAt(open, to);
}

function functionAt({ functions }: OpenImage, at: Address): SlotTarget | null {
  const imported = functions.importAt(at);
  return imported ? { kind: "import", import: imported } : functions.has(at) ? { kind: "function", address: functions.realStart(at) } : null;
}

function withoutCopies(targets: readonly SlotTarget[]): SlotTarget[] {
  return [...new Map(targets.map((target) => [target.kind === "import" ? target.import : target.address, target])).values()];
}

/** Such as `strcmp`, `strcmp or strcasecmp`, or `do_log at first` when the program can change it, or `one of 12 in 0x5100: do_add, do_list, do_quit, do_help, ...`. */
export function calledText({ names }: OpenImage, { targets, table, canChange, canHaveMore }: Called): string {
  const all = targets.map((target) => (target.kind === "import" ? target.import.sourceName : names.ofFunction(target.address)));
  if (table === null && all.length <= 2) return `${all.join(" or ")}${canChange ? " at first" : ""}`;
  const from = `${table === null ? "" : ` in ${hex(table)}`}${canChange ? " at first" : ""}`;
  return `one of ${all.length}${canHaveMore ? " or more" : ""}${from}: ${all.slice(0, MAX_NAMES).join(", ")}${all.length > MAX_NAMES ? ", ..." : ""}`;
}
