import type { Register } from "../../decoder/index.ts";
import type { Address } from "../../shared/index.ts";
import type { CallTarget, CodeFunction } from "../discovery/function.ts";
import { describePointer, readTypedString } from "../listing/reference.ts";
import type { OpenImage } from "../openImage.ts";
import { enumText } from "../values/enumText.ts";
import { isLikeCode } from "../values/integerText.ts";
import { isCharacter } from "../values/simpleValue.ts";
import type { Signature } from "../signatures/signatures.ts";
import { conventionAt, resultPlaceOf } from "./convention.ts";
import { type Expression, expressionText, numberText } from "./expression.ts";
import type { Expressions } from "./expressions.ts";
import { ParametersReader } from "./parametersRead.ts";
import { pointedBy, shapeOfTyped, sizeOfTyped, type Typed } from "./typed.ts";
import type { Node } from "./node.ts";
import type { Step, ValueFlow } from "./valueFlow.ts";
import { nameOfRegister } from "./variables.ts";

const WORD = 8;
/** gander does not know where the caller puts it: a number with a fraction, or a record in several registers. */
const NOT_KNOWN = "?";
const MORE = "...";
/** An empty buffer is not a text. */
const MIN_TEXT = 2;

/**
 * What the program gives to each function that it calls, by the address of the call. The calls to a function that nothing says
 * the parameters of are left out.
 */
export function findArguments(open: OpenImage, entry: CodeFunction, flow: ValueFlow, expressions: Expressions): Map<Address, readonly string[]> {
  const reader = new ParametersReader(open);
  const inRegister = (register: number, at: Address, type: Typed | null) =>
    argumentText(expressions.ofRegister(register, at, (type && sizeOfTyped(type)) || WORD), type) ?? nameOfRegister(register);
  /** The arguments that a text such as `"%s: %d"` asks for. */
  const afterFormat = (signature: Signature, known: Step["arguments"], at: Address): string[] => {
    const { name, parameters } = signature.function;
    const last = known.at(-1);
    const reference = last?.value.source.kind === "globalAddress" ? describePointer(open, last.value.source.at) : null;
    const format = reference?.kind === "string" ? reference.text : last ? typedText(open, last) : null;
    const asked = format === null ? [] : name?.includes("scanf") ? inputsIn(format) : formatsIn(format);
    if (asked.length === 0) return [MORE];
    const convention = conventionAt(open, null);
    const { arguments: registers, byPosition } = convention;
    const free = registers.slice((byPosition ? parameters.length : known.length) + Number(resultPlaceOf(signature, convention) !== null));
    return asked.map((isFloat) => {
      const register = isFloat && !byPosition ? undefined : free.shift();
      return isFloat || register === undefined ? NOT_KNOWN : inRegister(register, at, null);
    });
  };
  const withSignature = (signature: Signature, { arguments: known }: Step, at: Address): string[] => {
    const placed = known.map((argument) => {
      const { place, type, value, width } = argument;
      const isPart = type !== null && (sizeOfTyped(type) ?? 0) > width; // the code wrote the rest with another instruction
      const string = isPart ? null : typedText(open, argument);
      const text = isPart ? NOT_KNOWN : string !== null ? JSON.stringify(string) : "register" in place ? inRegister(place.register, at, type) : argumentText(expressions.ofValue(value, at, (type && sizeOfTyped(type)) || WORD), type) ?? NOT_KNOWN;
      return { argument, text };
    });
    const inOrder = placed.map(({ text }) => text);
    const all = signature.function.parameters.map(({ name, type }) => {
      const next = placed[0]?.argument;
      const shape = type === null ? null : shapeOfTyped({ types: signature.types, id: type });
      const isFloat = shape?.kind === "number" && shape.format === "float";
      // On Windows a large record has no type here, because the register only has a pointer to it.
      const isNext = next?.name === name && (next.type ? next.type.id === type : !isFloat);
      return isNext ? placed.shift()!.text : NOT_KNOWN;
    });
    const texts = placed.length > 0 ? inOrder : all; // an argument in several registers has several places
    return signature.function.variadic ? [...texts, ...afterFormat(signature, known, at)] : texts;
  };

  /** The ones that a function with `...` gets. The others can have anything, because it keeps all of them. */
  const preparedOf = (all: readonly (Register | null)[], at: Address) => {
    const isPrepared = (register: Register | null) => register !== null && expressions.isPrepared(register, at);
    // In `fail(self, "no memory")`, the first one can still be there from the start of the function.
    const first = all.findIndex((register) => register === null || flow.calls.get(at)?.registers[register] !== flow.start[register]);
    if (first < 0 || !isPrepared(all[first]!)) return [];
    const end = all.findIndex((register, i) => i > first && !isPrepared(register));
    return end < 0 ? all : all.slice(0, end);
  };

  const found = new Map<Address, readonly string[]>();
  for (const [at, to] of targetsOf(entry, flow)) {
    const step = flow.steps.get(at);
    if (!step) continue;
    const signature = to.kind === "function" ? open.signatures.at(to.address) : to.kind === "import" ? open.signatures.ofImport(to.import) : null;
    if (signature) {
      found.set(at, withSignature(signature, step, at));
      continue;
    }
    const parameters = to.kind === "function" ? reader.of(to.address) : null;
    if (!parameters) continue;
    const registers = parameters.isVariadic ? preparedOf(parameters.registers, at) : parameters.registers;
    found.set(at, [...registers.map((register) => (register === null ? NOT_KNOWN : inRegister(register, at, null))), ...(parameters.isVariadic ? [MORE] : [])]);
  }
  return found;
}

/** The text whose address the program gives, when only the type says that it is one, because its bytes look like a pointer. */
function typedText(open: OpenImage, { type, value: { source } }: { type: Typed | null; value: Node }): string | null {
  const target = type && pointedBy(type);
  if (!target || !isCharacter(shapeOfTyped(target)) || source.kind !== "globalAddress") return null;
  return describePointer(open, source.at).kind === "address" ? readTypedString(open, source.at, MIN_TEXT) : null;
}

/** true for each number with a fraction that a format of printf asks for, and false for each other argument. */
function formatsIn(format: string): boolean[] {
  const all = format.matchAll(/%[-+ #0']*(\*|\d+)?(?:\.(\*|\d+)?)?(?:hh|h|ll|l|z|j|t|L)?([a-zA-Z%])/g);
  return [...all].flatMap(([, width, precision, kind]) => [...[width, precision].filter((text) => text === "*").map(() => false), ...(kind === "%" || kind === "m" ? [] : [/[aAeEfFgG]/.test(kind!)])]);
}

/** The same for scanf: a pointer for each value that it keeps. */
function inputsIn(format: string): boolean[] {
  const all = format.matchAll(/%(\*)?m?\d*(?:hh|h|ll|l|z|j|t|L)?(?:\[\^?\]?[^\]]*\]|([a-zA-Z%]))/g);
  return [...all].flatMap(([, star, kind]) => (star || kind === "%" ? [] : [false]));
}

/** What each call goes to, also through a register when it can only be one function. */
export function targetsOf({ calls }: CodeFunction, { called }: ValueFlow): Map<Address, CallTarget> {
  const targets = new Map(calls.map(({ from, to }) => [from, to]));
  for (const [at, { targets: [first, ...others], canChange }] of called) if (first && others.length === 0 && !canChange) targets.set(at, first);
  return targets;
}

/** With the sign that the type says. */
function argumentText(expression: Expression | null, type: Typed | null): string | null {
  if (expression?.kind !== "number" || !type) return expression && expressionText(expression);
  const shape = shapeOfTyped(type);
  if (shape?.kind === "number" && shape.format === "float") return null; // these are the bits of a number with a fraction
  if (shape?.kind === "enum") return enumText(shape, expression.value, Number(shape.size ?? WORD) * 8) ?? numberText(expression.value);
  if (shape?.kind !== "number" || shape.format !== "signed") return numberText(expression.value);
  const bits = Number(shape.size ?? WORD) * 8;
  const signed = BigInt.asIntN(bits, expression.value);
  return numberText(isLikeCode(signed) ? BigInt.asUintN(bits, signed) : signed);
}
