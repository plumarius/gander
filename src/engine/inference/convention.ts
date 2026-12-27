import type { Register } from "../../decoder/index.ts";
import type { Place } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";
import type { Signature } from "../signatures/signatures.ts";
import { type CallRegisters, SYSTEM_V } from "../code/callRegisters.ts";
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
export interface Convention extends CallRegisters {
  language: "C" | "Go";
  /** null: no register has it. */
  result: Register | null;
  /** How many arguments can be in vector registers, from xmm0. */
  floatArguments: number;
  /** What the types of a function say. `argumentsOf` also knows what the debug information says. */
  layout(signature: Signature): Layout;
}

/** What C and C++ do on Linux. */
export const C: Convention = {
  language: "C", ...SYSTEM_V, result: 0, floatArguments: 8,
  layout: (signature) => ({ arguments: inOrder(signature), results: resultsOf(signature) }),
};

const CONVENTIONS = { goRegisters: GO_REGISTERS, goStack: GO_STACK };

/** `start`: null for a function of another file. */
export function conventionAt({ image }: Pick<OpenImage, "image">, start: Address | null): Convention {
  const other = start === null ? undefined : image.conventions.get(start);
  return other ? CONVENTIONS[other] : C;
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
  return parameters.flatMap(({ name, type: id }, i) => {
    const place = places[i];
    const register = place?.kind === "register" ? registerOf(place.register) : null;
    const found: ArgumentPlace | null = register !== null ? { register } : isFromCaller(place) ? { stack: Number(place.offset) } : null;
    return found ? [{ place: found, name, type: id === null ? null : { types, id } }] : [];
  });
}

const isNotVector = (placed: Placed<AnyPlace>): placed is Placed => !("vector" in placed.place);

/** The caller wrote it before the call. */
const isFromCaller = (place: Place | undefined): place is Place & { kind: "callFrame" } => place?.kind === "callFrame" && place.offset >= 0n;

function inOrder({ function: { parameters, returns }, types }: Signature): Placed<AnyPlace>[] {
  const hidden: ArgumentShape[] = returns !== null && isInMemory({ types, id: returns }) ? [{ kind: "general" }] : []; // where to write the result
  const known: Placed<ArgumentShape>[] = [];
  for (const { name, type: id } of parameters) {
    const type = id === null ? null : { types, id };
    const place = argumentShape(type);
    if (place === null) break;
    known.push({ place, name, type });
  }
  const places = assign(C, [...hidden, ...known.map(({ place }) => place)]).slice(hidden.length);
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
export const isInMemory = (type: Typed) => isRecord(shapeOfTyped(type)) && (sizeOfTyped(type) ?? 0) > 16;

/** Also in a part of a record. A damaged file can have a record inside itself. */
function hasFloat(type: Typed, depth = 0): boolean {
  const shape = shapeOfTyped(type);
  if (shape?.kind === "number") return shape.format === "float";
  const parts = isRecord(shape) ? shape.members.map((member) => member.type) : shape?.kind === "array" ? [shape.of] : [];
  return depth < MAX_DEPTH && parts.some((id) => id !== null && hasFloat({ types: type.types, id }, depth + 1));
}
