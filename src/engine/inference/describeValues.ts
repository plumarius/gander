import { type Address, address as toAddress } from "../../shared/index.ts";
import type { CodeFunction } from "../discovery/function.ts";
import type { OpenImage } from "../openImage.ts";
import { findArguments, targetsOf } from "./callArguments.ts";
import { type Called, calledText } from "./called.ts";
import { findConditions, type JumpCondition } from "./conditions.ts";
import { conventionAt } from "./convention.ts";
import { elementText } from "./element.ts";
import { named, type NamedValue } from "./expression.ts";
import { Expressions } from "./expressions.ts";
import { followHistory, followValues } from "./followValues.ts";
import { describeFrame, type FramePlace, nameOfPlace, operandsOf, type UsedOperand } from "./frame.ts";
import { readGraph } from "./graph.ts";
import { type Node, offsetOf } from "./node.ts";
import { globalPart, nameValues, pointedPart, solveTypes, stackPart, typeIn } from "./solveTypes.ts";
import { isRecord, nameOfType, shapeOfTyped, type Field, type Typed, type Width } from "./typed.ts";
import { hasTooMuchCode } from "./tooMuchCode.ts";
import type { ValueFlow } from "./valueFlow.ts";
import { LocalVariables } from "./variables.ts";

/** What an instruction means in the source, as far as the types say it. */
export interface Meaning {
  /** What it reads, writes or takes the address of, such as `it->ai_family`. */
  operand: string | null;
  /** The parameter that it prepares for the next call. */
  argument: string | null;
  /** Another function, whose declaration by the user or an agent gave the type of the operand. */
  from: Address | null;
  /** The member of a declared record that the operand uses. */
  member: MeantMember | null;
  /** What a call reaches, when the instruction does not have the address. */
  called: Called | null;
}

/** `name`: null when the record says nothing about it. `size`: the bytes that the code uses. */
export interface MeantMember { record: string; offset: number; name: string | null; size: number }

export interface FunctionValues {
  /** What the instructions mean, by address. The ones that say nothing are left out. */
  meanings: ReadonlyMap<Address, Meaning>;
  /** What must be true for each conditional jump to happen. The ones that gander has no words for are left out. */
  conditions: ReadonlyMap<Address, JumpCondition>;
  /** What each call gives to the function. The ones where nothing says what that one takes are left out. */
  arguments: ReadonlyMap<Address, readonly string[]>;
  /** How many bytes the function has on the stack before each instruction. Left out where it is not known. */
  depths: ReadonlyMap<Address, number>;
  /** The places of the stack that it uses, in order of address. null: it has too much code. */
  frame: readonly FramePlace[] | null;
}

export function describeValues(open: OpenImage, entry: CodeFunction): FunctionValues {
  const meanings = new Map<Address, Meaning>();
  if (hasTooMuchCode(entry)) return { meanings, conditions: new Map(), arguments: new Map(), depths: new Map(), frame: null };
  const flow = followValues(open, entry);
  const variables = new LocalVariables(open.debugFunctions.get(entry.address), open.debug.types, flow);
  solveTypes(open, flow, variables, open.declarations.spread?.hints(entry, flow));

  const depths = new Map<Address, number>();
  for (const [at, step] of flow.steps) {
    const depth = offsetOf(step.stack);
    if (depth !== null) depths.set(at, -depth);
  }
  const operands = operandsOf(flow);
  const texts = new Map<Address, NamedValue>();
  for (const [at, place] of operands) {
    const operand = describeOperand(open, place, at, flow, variables);
    if (operand === null) continue;
    const shape = operand.type && place.width !== "address" ? shapeOfTyped(operand.type) : null;
    if (place.index === null) texts.set(at, { ...named(operand.text), ...(shape?.kind === "enum" ? { enum: shape } : {}) });
    const { origin } = operand.provenance ?? {};
    meanings.set(at, { operand: operand.text, argument: null, from: origin && "at" in origin && origin.at !== entry.address ? origin.at : null, member: operand.member, called: null });
  }
  for (const [at, step] of flow.steps) {
    const element = elementText(open, entry, step);
    if (element !== null && !meanings.has(at)) meanings.set(at, { operand: element, argument: null, from: null, member: null, called: null });
  }
  for (const [at, called] of flow.called) {
    const known = meanings.get(at);
    meanings.set(at, { argument: null, from: null, member: null, ...known, operand: `${known?.operand ? `${known.operand}, ` : ""}${calledText(open, called)}`, called });
  }
  for (const { arguments: all } of flow.steps.values()) {
    for (const { name, writtenBy } of all) {
      if (name !== null && writtenBy !== null) meanings.set(writtenBy, { operand: null, from: null, member: null, called: null, ...meanings.get(writtenBy), argument: name });
    }
  }
  return { meanings, ...describeInWords(open, entry, flow, texts), depths, frame: describeFrame(flow, operands, variables) };
}

/** `operands`: what the operand of an instruction means. */
function describeInWords(open: OpenImage, entry: CodeFunction, known: ValueFlow, operands: ReadonlyMap<Address, NamedValue>): Pick<FunctionValues, "conditions" | "arguments"> {
  const { flow, history } = followHistory(open, entry, known);
  nameValues(open, flow, new LocalVariables(open.debugFunctions.get(entry.address), open.debug.types, flow));
  const expressions = new Expressions(open, flow, history, operands, namesOfCalls(open, entry, flow), conventionAt(open, entry.address).arguments);
  const conditions = findConditions(readGraph(open.code, open.functions, entry), entry.address, expressions, flow);
  return { conditions, arguments: findArguments(open, entry, flow, expressions) };
}

/** Of what each call goes to, when it can only be one function. */
function namesOfCalls(open: OpenImage, entry: CodeFunction, flow: ValueFlow): Map<Address, string> {
  return new Map([...targetsOf(entry, flow)].flatMap(([at, to]) => {
    const imported = to.kind === "function" ? open.functions.importAt(open.functions.realStart(to.address)) : to.kind === "import" ? to.import : null;
    return imported ? [[at, imported.sourceName]] : to.kind === "function" ? [[at, open.names.ofFunction(to.address)]] : [];
  }));
}

interface OperandText extends Pick<Node, "provenance"> { text: string; member: MeantMember | null; type?: Typed | null }

function describeOperand(open: OpenImage, place: UsedOperand, at: Address, { claimedPlaces, saved }: ValueFlow, variables: LocalVariables): OperandText | null {
  const { index, scale, width, value: base } = place;
  const offset = Number(place.displacement);
  const start = offsetOf(base);
  const mark = width === "address" ? "&" : "";
  if (start !== null) {
    if (index !== null) return null;
    const known = variables.onStack(start + offset, at, width);
    if (known) return { text: `${mark}${known.variable.name ?? ""}${known.path}`, provenance: null, member: null, type: typeIn(known) };
    const part = stackPart(claimedPlaces, start + offset, width);
    if (part && part.path !== "") return { text: `${mark}${nameOfType(part.of)}${part.path}`, provenance: part.provenance, member: memberOf(open, part.field, width), type: typeIn(part) };
    return { text: `${mark}${nameOfPlace(start + offset, saved)}`, provenance: null, member: null };
  }
  const part = pointedPart(base, offset, index === null ? null : scale, width);
  if (!part) {
    // A record that somebody is still writing has no member there yet.
    const field = base.target && width !== "address" && index === null && offset >= 0 && isRecord(shapeOfTyped(base.target)) ? { record: base.target, offset, name: null } : null;
    const member = memberOf(open, field, width);
    return member && { text: `${nameOfPointer(open, base)!.text}+0x${offset.toString(16)}`, provenance: base.provenance, member };
  }
  // `lea rax, [rbx]` and `add rbx, 8` of a number say nothing about a member.
  if (width === "address" && part.path === "") return null;
  const pointer = nameOfPointer(open, base);
  if (!pointer) return null;
  const member = index === null ? memberOf(open, part.field, width) : null;
  const text = member && member.name === null && part.path === "" ? `${mark}${pointer.text}+0x${offset.toString(16)}` : textThrough(pointer, part.path, mark, index !== null);
  return { text, provenance: base.provenance, member, type: typeIn(part) };
}

/** null: the record is not from a declaration, so nobody can give it a member. */
function memberOf({ declarations }: OpenImage, field: Field | null, width: Width): MeantMember | null {
  return field?.record.types === declarations.types && field ? { record: nameOfType(field.record), offset: field.offset, name: field.name, size: width === "address" ? 1 : width } : null;
}

function textThrough(pointer: { text: string; isObject: boolean }, path: string, mark: string, hasIndex: boolean): string {
  if (hasIndex) return `${mark}${pointer.text}[...]${path}`;
  if (pointer.isObject) return `${mark}${pointer.text}${path}`;
  if (path === "") return `${mark}*${pointer.text}`;
  return path.startsWith(".") ? `${mark}${pointer.text}->${path.slice(1)}` : `${mark}${pointer.text}${path}`;
}

/** `isObject`: the text is what is at the address, and not the pointer. null: "a pointer to int" would not help. */
function nameOfPointer(open: OpenImage, { source, name, target }: Node): { text: string; isObject: boolean } | null {
  if (name !== null) return { text: name, isObject: false };
  if (source.kind === "globalAddress") return { text: globalPart(open, source.at, "address")?.path ?? "", isObject: true };
  if (source.kind === "global") {
    const found = globalPart(open, toAddress(source.at), source.width);
    if (found) return { text: found.path, isObject: false };
  }
  return isRecord(shapeOfTyped(target!)) ? { text: nameOfType(target!), isObject: false } : null;
}
