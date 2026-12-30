import type { TypeId } from "../../loaders/index.ts";
import type { Signature } from "../signatures/signatures.ts";
import { assign } from "../inference/assign.ts";
import type { Convention } from "../inference/convention.ts";
import { hidesDictionary } from "../inference/goConvention.ts";
import { nameOfRegister } from "../inference/variables.ts";
import { isRecord, shapeOfTyped, sizeOfTyped } from "../inference/typed.ts";
import type { FuzzArgument } from "./argument.ts";
import { STACK_SIZE } from "./layout.ts";
import { integerBytes } from "../run/integers.ts";
import type { Shape } from "../values/shape.ts";
import { REGISTERS } from "../run/liveValues.ts";

/** The first values of a call. What ran before, such as a constructor, leaves others, and an argument that the user did not give has to be zero. */
export const EMPTY_REGISTERS: readonly (readonly [name: string, value: Uint8Array])[] = [
  ...REGISTERS.map((name) => [name, new Uint8Array(8)] as const), ...Array.from({ length: 16 }, (_, i) => [`xmm${i}`, new Uint8Array(16)] as const),
];

const MAX_RESULT = Number(STACK_SIZE / 2n);

/** Where a call puts its arguments. Each entry of `stack` has 8 bytes. `resultSize`: the bytes of the stack where the function writes its results. */
export interface Call { registers: Map<string, Uint8Array>; stack: bigint[]; resultSize: number; sizes: SizePlace[] }

/** Where the function gets how many bytes a fuzzer gives it: a register, or an entry of the stack. */
export type SizePlace = { register: string } | { entry: number };

/** What the user gives to a function. When the name says that the caller gives a place for the result, it is one more, because the name does not say how large the result is. */
export function parametersToGive({ function: { parameters }, resultPlace }: Signature): readonly { name: string | null; type: TypeId | null }[] {
  return resultPlace === undefined ? parameters : parameters.toSpliced(resultPlace, 0, { name: "the place for the result", type: null, places: [], scope: null });
}

/** Puts the arguments where the function takes them. `addressOf`: the address that the function gets for an argument that is in memory. */
export function prepareCall(signature: Signature | null, given: readonly FuzzArgument[], convention: Convention, addressOf: (index: number) => bigint): Call | { problem: string } {
  const parameters = signature && parametersToGive(signature);
  if (signature && given.length < parameters!.length) {
    return { problem: `it needs ${parameters!.length} arguments: ${parameters!.map(({ name }, i) => name ?? `argument ${i + 1}`).join(", ")}` };
  }
  const shapeOf = (id: TypeId | null | undefined) => (id == null ? null : shapeOfTyped({ types: signature!.types, id }));
  const isGivenByAddress = (id: TypeId | null) => id !== null && convention.takesAddress?.({ types: signature!.types, id });
  if (parameters?.some(({ type }) => isRecord(shapeOf(type)) && !isGivenByAddress(type))) return { problem: "it takes a struct that is not behind a pointer, and gander cannot give one yet" };
  const isWide = (shape: Shape) => shape?.kind === "array" || (shape?.kind === "number" && (shape.format === "other" || (shape.size ?? 0n) > 8n));
  if (parameters?.some(({ type }) => isWide(shapeOf(type)) && !isGivenByAddress(type))) return { problem: "it takes an array, a complex number or a number of more than 8 bytes, and gander cannot give one yet" };
  if (signature && convention.language === "Go" && hidesDictionary(signature)) return { problem: "it is generic and takes a dictionary of its types, and gander cannot give one yet" };
  const returns = signature?.function.returns;
  if (returns != null && convention.returnsInMemory?.({ types: signature!.types, id: returns })) return { problem: "it returns a struct that does not fit in registers, and gander cannot take one yet" };

  const registers = new Map<string, Uint8Array>();
  const stack = new Array<bigint>((convention.stackStart ?? 0) / 8).fill(0n);
  const sizes: SizePlace[] = [];
  const isFloat = given.map((argument, i) => {
    const shape = shapeOf(parameters?.[i]?.type);
    return shape?.kind === "number" ? shape.format === "float" : argument.kind === "float";
  });
  const places = assign(convention, isFloat.map((float) => ({ kind: float ? "float" : "general" })));
  for (const [i, argument] of given.entries()) {
    const place = places[i]!;
    if (isFloat[i]) {
      if (argument.kind !== "float" && argument.kind !== "integer") return { problem: `the argument ${i + 1} is a number` };
      const shape = shapeOf(parameters?.[i]?.type);
      const bytes = floatBytes(Number(argument.value), shape?.kind === "number" ? Number(shape.size) : 8);
      if ("vector" in place) {
        registers.set(`xmm${place.vector}`, bytes);
        // On Windows, a function with `...` reads it from the general register.
        if (convention.byPosition) registers.set(nameOfRegister(convention.arguments[i]!), bytes.slice(0, 8));
      } else stack.push(new DataView(bytes.buffer).getBigUint64(0, true));
      continue;
    }
    if (argument.kind === "float") return { problem: `the argument ${i + 1} cannot have a fraction` };
    const value = argument.kind === "integer" ? argument.value : argument.kind === "size" ? 0n : addressOf(i);
    const register = "register" in place ? nameOfRegister(place.register) : null;
    if (argument.kind === "size") sizes.push(register !== null ? { register } : { entry: stack.length });
    if (register !== null) registers.set(register, integerBytes(value));
    else stack.push(value);
  }
  // C gives each of them 8 bytes, and Go only the ones of its type.
  if (convention.language === "Go" && stack.length > 0) return { problem: "it takes arguments of Go on the stack, and gander cannot give them yet" };
  if (convention.language === "C") registers.set("rax", integerBytes(BigInt(places.filter((place) => "vector" in place).length))); // a function like printf reads how many there are
  const results = signature ? convention.layout(signature).results : [];
  const resultSize = Math.max(0, ...results.map(({ place, type }) => ("stack" in place ? place.stack + sizeOfTyped(type!)! : 0)));
  if (resultSize > MAX_RESULT) return { problem: "its result does not fit in the stack" };
  return { registers, stack, resultSize, sizes };
}

function floatBytes(value: number, size: number): Uint8Array {
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  if (size === 4) view.setFloat32(0, value, true);
  else view.setFloat64(0, value, true);
  return bytes;
}
