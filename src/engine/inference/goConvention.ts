import type { Register } from "../../decoder/index.ts";
import type { Signature } from "../signatures/signatures.ts";
import type { AnyPlace } from "./assign.ts";
import type { Convention, Layout, Placed } from "./convention.ts";
import type { Shape } from "../values/shape.ts";
import { isRecord, MAX_DEPTH, shapeOfTyped, sizeOfTyped, type Typed } from "./typed.ts";

/** rax, rbx, rcx, rdi, rsi and r8 to r11, for the arguments and also for the results. */
const REGISTERS: readonly Register[] = [0, 3, 1, 7, 6, 8, 9, 10, 11];
/** All but rsp, rbp and r14, which has the goroutine. */
const CHANGED_BY_CALLS: readonly Register[] = [0, 1, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 15];
/** xmm0 to xmm14. */
const FLOAT_REGISTERS = 15;
const WORD = 8;

/** `type`: null when it is not known. "dictionary": what a generic function needs to know of its types, in one register. */
type Value = { name: string | null; type: Typed | null } | "dictionary";

/** One value that takes a register of its own, as the length of a string. */
interface Leaf { path: string; type: Typed; isFloat: boolean }

/** What Go does since 1.17: https://go.dev/s/regabi. */
export const GO_REGISTERS: Convention = {
  language: "Go", arguments: REGISTERS, result: 0, changedByCalls: CHANGED_BY_CALLS, floatArguments: FLOAT_REGISTERS,
  layout: (signature) => layout(signature, REGISTERS, FLOAT_REGISTERS),
};

/** What Go did before, and what its assembly still does. The results are on the stack too, after the arguments. */
export const GO_STACK: Convention = {
  language: "Go", arguments: [], result: null, changedByCalls: CHANGED_BY_CALLS, floatArguments: 0,
  layout: (signature) => layout(signature, [], 0),
};

const layout = (signature: Signature, registers: readonly Register[], floatRegisters: number): Layout =>
  ({ arguments: place(parametersOf(signature), registers, floatRegisters), results: place(resultsOf(signature), registers, floatRegisters) });

/** The function takes a dictionary that its signature does not have. */
export const hidesDictionary = (signature: Signature): boolean => parametersOf(signature).includes("dictionary");

function parametersOf({ origin, function: { name, parameters }, types }: Signature): Value[] {
  const all: Value[] = parameters.map(({ name, type }) => ({ name, type: type === null ? null : { types, id: type } }));
  // Old versions do not say in the debug information that there is a dictionary. A function inside another one has none.
  const isGeneric = origin === "debugInfo" && name !== null && name.includes("[go.shape.") && !/\.func\d+(\.\d+)*$/.test(name);
  if (!isGeneric || parameters.some((each) => each.name === ".dict")) return all;
  const isMethod = /\]\)?\.[^.[\]]+$/.test(name);
  return all.toSpliced(isMethod ? 1 : 0, 0, "dictionary");
}

/** A declaration in C has at most one. Without a name, its parts still have theirs. */
function resultsOf({ function: { results, returns }, types }: Signature): Value[] {
  if (results.length > 0) return results.map(({ name, type }) => ({ name: name ?? "", type: type === null ? null : { types, id: type } }));
  return returns === null ? [] : [{ name: "", type: { types, id: returns } }];
}

function place(values: readonly Value[], registers: readonly Register[], floatRegisters: number): Placed<AnyPlace>[] {
  const found: Placed<AnyPlace>[] = [];
  let [integers, floats, stack] = [0, 0, 0];
  for (const value of values) {
    if (value === "dictionary") {
      if (integers < registers.length) integers++;
      else stack += WORD;
      continue;
    }
    const { name, type } = value;
    const size = type && sizeOfTyped(type);
    if (type === null || size === null || !Number.isSafeInteger(stack + size)) break; // the next ones could be anywhere
    const leaves = size === 0 ? null : leavesOf(type);
    const own = leaves?.filter(({ isFloat }) => !isFloat) ?? [];
    // A value is never in both: when one of its parts does not fit in a register, all of it goes on the stack.
    if (leaves && integers + own.length <= registers.length && floats + leaves.length - own.length <= floatRegisters) {
      for (const { path, type, isFloat } of leaves) {
        found.push({ place: isFloat ? { vector: floats++ } : { register: registers[integers++]! }, name: name === null ? null : name + path, type });
      }
    } else {
      const align = alignmentOf(type);
      stack = Math.ceil(stack / align) * align;
      if (size > 0) found.push({ place: { stack }, name, type }); // without bytes, it only aligns the next one
      stack += size;
    }
  }
  return found;
}

/** null: Go never puts it in registers, because it has an array of several elements. */
function leavesOf(type: Typed, path = "", depth = 0): Leaf[] | null {
  const shape = shapeOfTyped(type);
  const inside = (parts: readonly { path: string; id: Typed["id"] | null }[]) => {
    const found: Leaf[] = [];
    for (const part of parts) {
      const leaves = part.id === null || depth > MAX_DEPTH ? null : leavesOf({ types: type.types, id: part.id }, path + part.path, depth + 1);
      if (!leaves) return null;
      found.push(...leaves);
    }
    return found;
  };
  if (shape?.kind === "union") return null;
  if (isRecord(shape)) return inside(shape.members.map(({ name, type: id }) => ({ path: name === null ? "" : `.${name}`, id })));
  if (shape?.kind === "array") {
    const count = shape.counts.reduce<bigint | null>((all, each) => (all === null || each === null ? null : all * each), 1n);
    return count === 0n ? [] : count === 1n ? inside([{ path: "[0]", id: shape.of }]) : null;
  }
  const size = sizeOfTyped(type) ?? WORD;
  if (isComplex(shape, size)) return ["real", "imag"].map((part) => ({ path: `.${part}`, type, isFloat: true }));
  return [{ path, type, isFloat: shape?.kind === "number" && shape.format === "float" }];
}

/** Two floats together, which the debug information gives as one number. */
const isComplex = (shape: Shape, size: number) => shape?.kind === "number" && (shape.format === "other" || size > WORD);

/** `seen`: a damaged type can have itself inside. */
function alignmentOf(type: Typed, seen = new Set<Typed["id"]>()): number {
  if (seen.has(type.id)) return 1;
  seen.add(type.id);
  const shape = shapeOfTyped(type);
  const parts = isRecord(shape) ? shape.members.map((member) => member.type) : shape?.kind === "array" ? [shape.of] : null;
  if (parts === null) {
    const size = sizeOfTyped(type) ?? WORD;
    return Math.min(WORD, Math.max(1, isComplex(shape, size) ? size / 2 : size));
  }
  return Math.max(1, ...parts.map((id) => (id === null ? 1 : alignmentOf({ types: type.types, id }, seen))));
}
