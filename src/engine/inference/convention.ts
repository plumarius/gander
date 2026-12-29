import type { Instruction, Register } from "../../decoder/index.ts";
import type { Place } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";
import type { Signature } from "../signatures/signatures.ts";
import { CALL_REGISTERS, type CallRegisters } from "../code/callRegisters.ts";
import { type AnyPlace, type ArgumentPlace, type ArgumentShape, assign } from "./assign.ts";
import { GO_REGISTERS, GO_STACK } from "./goConvention.ts";
import { registerOf } from "./variables.ts";
import { isRecord, MAX_DEPTH, shapeOfTyped, sizeOfTyped, type Typed } from "./typed.ts";

/** An argument, a result, or a part of one that has a register of its own. */
export interface Placed<Where = ArgumentPlace> { place: Where; name: string | null; type: Typed | null }

/** Where the values of a call are. The ones with no known place are left out. */
export interface Layout {
  arguments: Placed<AnyPlace>[];
  /** The stack counts from the end of the arguments that are there. */
  results: Placed<AnyPlace>[];
}

/** Where a function takes its arguments and leaves its result. */
export interface Convention extends Omit<CallRegisters, "changedMask"> {
  language: "C" | "Go";
  /** null: no register has it. */
  result: Register | null;
  /** How many arguments can be in vector registers, from xmm0. */
  floatArguments: number;
  /** The third argument is always in the third register, of one kind or the other. */
  byPosition?: boolean;
  /** The bytes before the first argument on the stack, where the function can keep the ones in registers. */
  stackStart?: number;
  /** The caller says where to write a result of this type, in the first argument. */
  returnsInMemory?(type: Typed): boolean;
  /** The caller gives the address of an argument of this type, and not its value. */
  takesAddress?(type: Typed): boolean;
  /** What the types of a function say. `argumentsOf` also knows what the debug information says. */
  layout(signature: Signature): Layout;
}

/** What C and C++ do on Linux. */
export const C: Convention = {
  language: "C", ...CALL_REGISTERS.systemV, result: 0, floatArguments: 8, returnsInMemory: isInMemory,
  layout: (signature) => ({ arguments: inOrder(signature, C, argumentShape), results: resultsOf(signature) }),
};

/** What they do on Windows, also with GCC. A record that does not fit in a register is behind a pointer. */
export const WINDOWS: Convention = {
  language: "C", ...CALL_REGISTERS.windows, result: 0, floatArguments: 4, byPosition: true, stackStart: 32, returnsInMemory: isResultBehindPointer, takesAddress: isBehindPointer,
  layout: (signature) => ({ arguments: inOrder(signature, WINDOWS, shapeOnWindows), results: resultsOnWindows(signature) }),
};

/** `__chkstk`, which touches the pages of a large frame. It takes the size in rax, and changes nothing that the function has. */
export const STACK_PROBE: Convention = { ...WINDOWS, arguments: [], changedByCalls: [10, 11], result: null };

const RSP = 4;

/** Only a function that got the size of its frame from a call subtracts a register from `rsp` right after it. `next` is the instruction after the call. */
export function isStackProbe({ image }: Pick<OpenImage, "image">, { operation, writes, flow }: Instruction): boolean {
  return image.platform.convention === "windows" && flow.kind === "next" && operation.kind === "other" && ((writes >> RSP) & 1) === 1;
}

const CONVENTIONS = { goRegisters: GO_REGISTERS, goStack: GO_STACK };
const CONVENTIONS_OF_C = { systemV: C, windows: WINDOWS };

/** `start`: null for a function of another file. */
export function conventionAt({ image }: Pick<OpenImage, "image">, start: Address | null): Convention {
  const other = start === null ? undefined : image.conventions.get(start);
  return other ? CONVENTIONS[other] : CONVENTIONS_OF_C[image.platform.convention];
}

const WORD = 8;

/** The arguments that are in general registers or on the stack. */
export function argumentsOf(convention: Convention, signature: Signature): Placed[] {
  const { origin, function: { parameters, ranges: [code] }, types } = signature;
  const inOrder = () => convention.layout(signature).arguments.filter(isNotVector);
  if (origin !== "debugInfo" || convention.language === "Go") return inOrder();
  // The debug information says where each one is when the function starts. The compiler can change the order for a static function.
  const places = parameters.map(({ places }) => places.find(({ range }) => !range || range.start === code!.start)?.place);
  // Code that is not optimized starts by copying the registers to its own part of the stack, so their places do not say where they were.
  if (places.every((place) => place?.kind === "memory" || place?.kind === "callFrame") && !places.every(isFromCaller)) return inOrder();
  const usual = usualStackPlaces(places, convention.layout(signature).arguments);
  return parameters.flatMap(({ name, type: id }, i) => {
    const place = places[i];
    const register = place?.kind === "register" ? registerOf(place.register) : null;
    const found: ArgumentPlace | null = register !== null ? { register } : isFromCaller(place) ? { stack: Number(place.offset) } : usual[i] ?? null;
    return found ? [{ place: found, name, type: id === null ? null : { types, id } }] : [];
  });
}

/**
 * Clang counts the places of the arguments on the stack from `rsp` after the function moved it, so they only say that they are there. They are
 * in the usual order, unless the compiler took an argument away: then one of the next ones is in a register, or has no place.
 */
function usualStackPlaces(places: readonly (Place | undefined)[], usual: readonly Placed<AnyPlace>[]): readonly (ArgumentPlace | null)[] {
  const isUsual = usual.every(({ place }, i) => {
    const found = places[i];
    if ("stack" in place) return found?.kind === "memory" || found?.kind === "callFrame";
    return !("register" in place) || found?.kind !== "register" || registerOf(found.register) === place.register;
  });
  return places.map((found, i) => {
    const place = usual[i]?.place;
    return isUsual && found?.kind === "memory" && place && "stack" in place ? place : null;
  });
}

const isNotVector = (placed: Placed<AnyPlace>): placed is Placed => !("vector" in placed.place);

/** The caller wrote it before the call. */
const isFromCaller = (place: Place | undefined): place is Place & { kind: "callFrame" } => place?.kind === "callFrame" && place.offset >= 0n;

/** Which argument is the place for the result that the caller gives. null: it gives none. */
export function resultPlaceOf({ function: { returns }, types, resultPlace }: Signature, convention: Convention): number | null {
  return resultPlace ?? (returns !== null && convention.returnsInMemory?.({ types, id: returns }) ? 0 : null);
}

function inOrder(signature: Signature, convention: Convention, shapeOf: typeof argumentShape): Placed<AnyPlace>[] {
  const { function: { parameters }, types } = signature;
  const known: Placed<ArgumentShape>[] = [];
  for (const { name, type: id } of parameters) {
    const type = id === null ? null : { types, id };
    const place = shapeOf(type);
    if (place === null) break;
    known.push({ place, name, type: place.isPointer ? null : type });
  }
  const shapes: ArgumentShape[] = known.map(({ place }) => place);
  const hidden = resultPlaceOf(signature, convention);
  if (hidden !== null) shapes.splice(hidden, 0, { kind: "general" });
  const places = assign(convention, shapes);
  if (hidden !== null) places.splice(hidden, 1);
  return known.map(({ name, type }, i) => ({ place: places[i]!, name, type }));
}

/** null: it can be in registers of both kinds, so the next arguments are not known. */
function argumentShape(type: Typed | null): ArgumentShape | null {
  const size = (type && sizeOfTyped(type)) ?? WORD;
  const words = Math.ceil(size / WORD);
  if (type === null || (!isInMemory(type) && !hasFloat(type))) return { kind: "general", words };
  if (isInMemory(type)) return { kind: "memory", words };
  const shape = shapeOfTyped(type);
  if (shape?.kind !== "number") return null;
  return shape.name === "long double" ? { kind: "memory", words, align: size } : { kind: "float" };
}

function isBehindPointer(type: Typed): boolean {
  return ![1, 2, 4, WORD].includes(sizeOfTyped(type) ?? WORD);
}

/** A vector such as `__m128` is an array for the compiler, and nothing else that a function returns is one. */
const isVector = (type: Typed) => shapeOfTyped(type)?.kind === "array";

function isResultBehindPointer(type: Typed): boolean {
  return !isVector(type) && isBehindPointer(type);
}

function shapeOnWindows(type: Typed | null): ArgumentShape {
  if (type && isBehindPointer(type)) return { kind: "general", isPointer: true };
  const shape = type && shapeOfTyped(type);
  return { kind: shape?.kind === "number" && shape.format === "float" ? "float" : "general" };
}

function resultsOnWindows(signature: Signature): Placed<AnyPlace>[] {
  const { function: { returns }, types } = signature;
  if (returns === null) return [];
  const type = { types, id: returns };
  if (resultPlaceOf(signature, WINDOWS) !== null) return [{ place: { register: 0 }, name: null, type: null }]; // the pointer that the caller gave
  return [{ place: isVector(type) || shapeOnWindows(type).kind === "float" ? { vector: 0 } : { register: 0 }, name: null, type }];
}

function resultsOf({ function: { returns }, types }: Signature): Placed<AnyPlace>[] {
  if (returns === null) return [];
  const type = { types, id: returns };
  const shape = shapeOfTyped(type);
  const isFloat = hasFloat(type);
  const isWide = (sizeOfTyped(type) ?? 0) > WORD;
  // These can be in registers of both kinds, or in others: `long double`, a complex number, and a record with a float.
  if (shape?.kind === "number" ? shape.format === "other" || (isFloat && isWide) : isFloat) return [];
  if (isWide) return [{ place: { register: 0 }, name: "rax", type: null }, { place: { register: 2 }, name: "rdx", type: null }];
  return [{ place: isFloat ? { vector: 0 } : { register: 0 }, name: null, type }];
}

/** It goes on the stack and not in registers. For a result, the caller says where to write it. */
function isInMemory(type: Typed): boolean {
  return isRecord(shapeOfTyped(type)) && (sizeOfTyped(type) ?? 0) > 16;
}

/** Also in a part of a record. A damaged file can have a record inside itself. */
function hasFloat(type: Typed, depth = 0): boolean {
  const shape = shapeOfTyped(type);
  if (shape?.kind === "number") return shape.format === "float";
  const parts = isRecord(shape) ? shape.members.map((member) => member.type) : shape?.kind === "array" ? [shape.of] : [];
  return depth < MAX_DEPTH && parts.some((id) => id !== null && hasFloat({ types: type.types, id }, depth + 1));
}
