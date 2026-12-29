import type { DebugVariable } from "../../loaders/index.ts";
import type { OpenImage } from "../openImage.ts";
import type { ValueFlow } from "./valueFlow.ts";
import { decideGiven, decideNeeded, type Evidence, pointedRecord } from "./evidence.ts";
import type { Claim, Node, Provenance } from "./node.ts";
import { hasTypeAt, isRecord, nameOfType, type Part, partAt, pointedBy, shapeOfTyped, sizeOfTyped, textOf, type Typed, type Width } from "./typed.ts";
import type { LocalVariables } from "./variables.ts";

/** Each round gives a type to the values that depend on the ones of the round before. Long chains are rare. */
const MAX_ROUNDS = 30;
const POINTER_SIZE = 8;

/** What other functions say about a value: what they need it to be, or what they give. "named": the name of its own function says it. */
export type Hint = Evidence & { kind: "needed" | "returned" | "fromCaller" | "named" };

export interface Hints {
  of: ReadonlyMap<Node, readonly Hint[]>;
  /** The results that are one of the arguments of the call, as in `memcpy`. */
  same: ReadonlyMap<Node, Node>;
}

const NO_HINTS: Hints = { of: new Map(), same: new Map() };

/**
 * Gives a type to the values of a function: what the program and its calls say, and what follows from that.
 * It can run again with other hints. What a caller gives, or a function returns, only counts when nothing else describes the value.
 */
export function solveTypes(open: OpenImage, flow: ValueFlow, variables: LocalVariables, { of: hints, same }: Hints = NO_HINTS): void {
  const { nodes, stackAddresses, claimedPlaces } = flow;
  nameValues(open, flow, variables);
  const all = [...nodes, ...stackAddresses.values()];
  for (const node of all) Object.assign(node, startOf(open, node, variables, hints.get(node) ?? []));
  settle(open, all, claimedPlaces, same);
  // The name of a function is the last source of ADR 0003: `void *` in a name says less than what another function gives.
  for (const node of all) {
    const claim = node.type || node.target ? null : fromName(node.declared) ?? chooseClaim(node.claims.filter(fromName));
    if (claim) Object.assign(node, { type: claim, target: pointedBy(claim), provenance: { origin: claim.origin, isFromCaller: false } });
  }
  settle(open, all, claimedPlaces, same);
}

const fromName = (claim: Claim | null): Claim | null => (claim?.origin.kind === "name" ? claim : null);

/** Gives types to the values that come from others, until there are no more. */
function settle(open: OpenImage, all: readonly Node[], claimedPlaces: ReadonlyMap<number, Node>, same: ReadonlyMap<Node, Node>): void {
  for (let round = 0; round < MAX_ROUNDS; round++) {
    // All the new types come from the ones of the round before, so the order of the values does not matter.
    const found = all.flatMap((node) => {
      const argument = node.target ? undefined : same.get(node);
      const type = node.type ?? argument?.type ?? typeOf(open, node, claimedPlaces);
      const target = node.target ?? argument?.target ?? (type && pointedBy(type)) ?? derivedTarget(node);
      return type === node.type && target === node.target ? [] : [{ node, type, target, provenance: node.provenance ?? argument?.provenance ?? provenanceOf(node, claimedPlaces) }];
    });
    if (found.length === 0) return;
    for (const { node, ...known } of found) Object.assign(node, known);
  }
}

/** What is known about a value before looking at the others. */
function startOf(open: OpenImage, node: Node, variables: LocalVariables, hints: readonly Hint[]): Pick<Node, "type" | "target" | "provenance"> {
  const own = targetOf(open, node, variables);
  if (node.declared && !fromName(node.declared)) return { type: node.declared, target: own ?? pointedBy(node.declared), provenance: { origin: node.declared.origin, isFromCaller: false } };
  // A function can take a `Shape` and treat it as a `Circle` in one branch, and that is not true for the others.
  const named = hints.find(({ kind }) => kind === "named");
  if (named) return { type: null, target: named.target, provenance: { origin: named.origin, isFromCaller: false } };
  const needed = decideNeeded(neededBy(node, hints));
  // A pointer to a number is weaker than any record, because code often looks at the first bytes of one.
  const claim = needed.kind === "unknown" ? chooseClaim(node.claims.filter((claim) => !fromName(claim))) : null;
  const others = hints.filter(({ kind }) => kind !== "needed");
  const decision = needed.kind !== "unknown" ? needed : claim && pointedBy(claim) ? null : decideGiven(others);
  const value = decision?.kind === "decided" ? decision.value : null;
  const origin = value?.origin ?? claim?.origin;
  return {
    type: value && "id" in value ? value : claim,
    target: own ?? value?.target ?? (claim && pointedBy(claim)),
    provenance: origin ? { origin, isFromCaller: value !== null && "kind" in value && value.kind === "fromCaller" } : null,
  };
}

/** All that needs a value to be a pointer to a record: the functions with a signature that take or return it, and the hints. */
export function neededBy({ claims }: Node, hints: readonly Hint[]): (Evidence & (Claim | Hint))[] {
  return [
    ...claims.flatMap((claim) => {
      const target = pointedRecord(claim);
      return target ? [{ ...claim, target }] : [];
    }),
    ...hints.filter(({ kind }) => kind === "needed"),
  ];
}

/** Takes the names and types of the variables that the debug information puts where the values are. */
export function nameValues({ debug: { types } }: OpenImage, { nodes, steps }: ValueFlow, variables: LocalVariables): void {
  const name = (node: Node, variable: DebugVariable | null) => {
    if (!variable || node.name !== null) return;
    node.name = variable.name;
    node.declared = variable.type === null ? null : { types, id: variable.type, origin: { kind: "debugInfo" } };
  };
  for (const [address, { instruction: { access, operation }, base }] of steps) {
    const register = access?.base ?? (operation.kind === "address" ? operation.of.base : null);
    if (base && register !== null) name(base, variables.inRegister(register, address));
  }
  for (const node of nodes) {
    const found = node.slot === null ? null : variables.onStack(node.slot);
    if (found?.start === node.slot) name(node, found.variable);
  }
}

/** The claim that says the most when no claim is about a record: a pointer, and then anything else. `void *` says nothing. */
function chooseClaim(claims: readonly Claim[]): Claim | null {
  return claims.find((claim) => pointedBy(claim) !== null) ?? claims.find((claim) => shapeOfTyped(claim)?.kind !== "pointer") ?? null;
}

/** What is at an address that the code computes itself. */
function targetOf(open: OpenImage, { source }: Node, variables: LocalVariables): Typed | null {
  if (source.kind === "stackAddress") return variables.onStack(source.offset)?.type ?? null;
  return source.kind === "globalAddress" ? targetIn(globalPart(open, source.at, "address")) : null;
}

function typeOf(open: OpenImage, { source }: Node, claimedPlaces: ReadonlyMap<number, Node>): Typed | null {
  switch (source.kind) {
    case "unknown": case "number": case "stackAddress": case "globalAddress": case "times": return null;
    case "global": return typeIn(globalPart(open, source.at, source.width));
    case "stackSlot": return typeIn(stackPart(claimedPlaces, source.offset, POINTER_SIZE));
    case "load": return typeIn(pointedPart(source.base, source.offset, source.scaled, source.width));
    // The address of an element of an array has the type of the array.
    case "address": return source.scaled !== null && source.offset === 0 && isWholeStep(source.base.target, source.scaled) ? source.base.type : null;
    case "oneOf": {
      const types = [...source.values].flatMap(({ type }) => type ?? []);
      return types.length > 0 && types.every((type) => textOf(type) === textOf(types[0]!)) ? types[0]! : null;
    }
  }
}

/** Where the type of a value comes from, through the values that it was made of. */
function provenanceOf({ source }: Node, claimedPlaces: ReadonlyMap<number, Node>): Provenance | null {
  switch (source.kind) {
    case "unknown": case "number": case "stackAddress": case "globalAddress": case "global": case "times": return null;
    case "load": case "address": return source.base.provenance;
    case "stackSlot": return stackPart(claimedPlaces, source.offset, POINTER_SIZE)?.provenance ?? null;
    case "oneOf": return [...source.values].find(({ provenance }) => provenance !== null)?.provenance ?? null;
  }
}

function derivedTarget({ source }: Node): Typed | null {
  return source.kind === "address" ? targetIn(pointedPart(source.base, source.offset, source.scaled, "address")) : null;
}

/** What an address inside of a record points to. null: the record does not say what it has there. */
const targetIn = (part: Part | null) => (part && part.field?.record !== part.type ? typeIn(part) : null);

export const typeIn = (part: Pick<Part, "type" | "isOneOfSeveral"> | null) => (part && !part.isOneOfSeveral ? part.type : null);

/** The part of a record that an operand means, from the value of its base register. */
export function pointedPart({ target }: Node, offset: number, scaled: number | null, width: Width): Part | null {
  if (!target || !isWholeStep(target, scaled)) return null;
  const size = sizeOfTyped(target);
  // A pointer to a number or to another pointer is often the start of an array, as `argv` is.
  if (offset === 0 || !size || offset % size !== 0 || scaled !== null || isRecord(shapeOfTyped(target))) return partAt(target, offset, width);
  const part = partAt(target, 0, width);
  return part && { ...part, path: `[${offset / size}]${part.path}` };
}

/** The program goes over whole elements, so the offset counts from the start of one. */
const isWholeStep = (target: Typed | null, scaled: number | null) => scaled === null || (target !== null && sizeOfTyped(target) === scaled);

/** The part of a variable that is always at the same address, with its name. */
export function globalPart({ variables, debug: { types } }: OpenImage, at: bigint, width: Width): Part | null {
  const variable = variables.at(at as never);
  const part = variable && partAt({ types, id: variable.type }, Number(at - variable.address), width);
  return part && { ...part, path: `${variable.name ?? ""}${part.path}` };
}

/** `of`: the whole record, which begins at `start`. */
export interface StackPart extends Part { of: Typed; start: number; provenance: Provenance }

/**
 * The part of a record on the stack whose address the code gives to a function, which says what it is. When a call takes
 * `&vm` and another one `&vm.queues[1]`, it is a part of `vm`.
 * null: also when two calls say different things, because the compiler uses the same place for two variables.
 */
export function stackPart(claimedPlaces: ReadonlyMap<number, Node>, offset: number, width: Width): StackPart | null {
  const starts = [...claimedPlaces.keys()].filter((start) => start <= offset).sort((a, b) => b - a);
  let found: StackPart | null = null;
  for (const start of starts) {
    const parts = partsFrom(claimedPlaces.get(start)!, start, offset, width);
    if (parts.length === 0) continue;
    // A `client` starts with an `object`, so a call that takes the object says nothing against the client.
    const whole = parts.find((part) => parts.every(({ of }) => nameOfType(of) === nameOfType(part.of) || hasTypeAt(part.of, 0, nameOfType(of))));
    if (found === null) {
      if (!whole) return null;
      found = whole;
    } else if (whole && hasTypeAt(whole.of, found.start - start, nameOfType(found.of))) found = whole;
  }
  return found;
}

const partsFrom = ({ claims }: Node, start: number, offset: number, width: Width): StackPart[] => (claims.every(fromName) ? claims : claims.filter((claim) => !fromName(claim))).flatMap((claim) => {
  const of = pointedBy(claim);
  const part = of && partAt(of, offset - start, width);
  return part ? { ...part, of, start, provenance: { origin: claim.origin, isFromCaller: false } } : [];
});
