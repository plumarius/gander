import type { Register } from "../../decoder/index.ts";
import type { Address } from "../../shared/index.ts";
import type { CodeFunction } from "../discovery/function.ts";
import { conventionAt } from "../inference/convention.ts";
import { followValues } from "../inference/followValues.ts";
import type { Node } from "../inference/node.ts";
import { decideGiven, decideNeeded, decideParameter, type Decision, type Evidence, isSameRecord, type Origin } from "../inference/evidence.ts";
import { type Hint, type Hints, neededBy, solveTypes } from "../inference/solveTypes.ts";
import { isRecord, shapeOfTyped } from "../inference/typed.ts";
import { hasTooMuchCode } from "../inference/tooMuchCode.ts";
import type { ValueFlow } from "../inference/valueFlow.ts";
import { LocalVariables } from "../inference/variables.ts";
import type { OpenImage } from "../openImage.ts";
import { CallerIndex } from "../routes/callers.ts";
import { NamedRecords } from "./namedRecords.ts";
import { Parameters } from "./parameters.ts";

/** A type that came to a function from another one. */
export interface Arrival extends Evidence {
  /** Only what somebody declared goes from one function to another. */
  origin: Extract<Origin, { at: Address }>;
  /** The function that it came from directly. */
  through: Address;
}

/** What a function gets from the others: the type of a parameter, or of its result when `register` is null. */
export interface Incoming { register: Register | null; decision: Exclude<Decision<Arrival>, { kind: "unknown" }> }

interface Visited { entry: CodeFunction; flow: ValueFlow; variables: LocalVariables }

/** More than any real function needs. Two functions could change what the other one says for ever. */
const MAX_VISITS = 100;
const UNKNOWN: Decision<Arrival> = { kind: "unknown" };

const placeOf = (start: Address, register: Register | null) => `${start} ${register ?? "result"}`;

/**
 * Takes the types that somebody declared for a function to the ones that call it and that it calls, and on from there
 * while there is something new. It never looks at a function that no type comes to, or that does not call one that has them.
 */
export class Spread {
  private readonly visited = new Map<Address, Visited | null>();
  private readonly callers: CallerIndex;
  /** The places where records came that cannot be the same one. Nothing goes on from them. */
  private readonly disagreements = new Set<string>();
  /** What the code of a function needs a parameter to be, by place. */
  private needed = new Map<string, Decision<Arrival>>();
  /** What the callers of a function give to it, by place and then by the address of the call. */
  private given = new Map<string, Map<Address, Arrival>>();
  /** What a function gives back, by place. */
  private returned = new Map<string, Decision<Arrival>>();
  /** The functions that always give back one of their parameters, as `memcpy` does. */
  private readonly returnedParameter = new Map<Address, Register>();
  /**
   * The language makes objects that only live for one line, as C++ and Rust do. The compiler puts one after the other at the same place
   * of the stack, and what a call says about the first is not true for the second. In C this is rare.
   */
  private readonly hasTemporaries: boolean;
  /** What the names of functions of C++ say about their parameters. */
  private named: NamedRecords | null = null;
  private readonly parameters = new Parameters((start) => {
    const visited = this.visit(start);
    return visited && { flow: visited.flow, registers: conventionAt(this.open, start).arguments, calls: this.callsOf(visited.entry.calls, visited.flow) };
  });

  /** `declared`: the functions with a declaration, and the places of imports that have one. The types start there. */
  constructor(private readonly open: OpenImage, private readonly declared: readonly Address[]) {
    this.callers = new CallerIndex(open, null);
    const { image: { guardedCode, imports, symbols }, classes } = open;
    // Not all the code of these languages has something to do after an exception, and not all the files have names.
    this.hasTemporaries = guardedCode.length > 0 || classes.all.length > 0 || [...imports, ...symbols].some(({ name }) => /^(_[ZR]|\?)/.test(name));
  }

  /** Works in small steps. */
  *run(): Generator<void, void> {
    const { types, written } = this.open.declarations.described;
    if (types) yield* (this.named = new NamedRecords(this.open, { types, written }, (start) => this.visit(start)?.flow ?? null)).find(this.parameters);
    // A type can go on before another one comes and disagrees. So it starts again without the places that disagree,
    // until there are no more of them.
    for (let before = -1; before < this.disagreements.size;) {
      before = this.disagreements.size;
      this.needed = new Map();
      this.given = new Map();
      this.returned = new Map();
      yield* this.follow();
    }
  }

  /** What came to a function from others. */
  incoming(start: Address): Incoming[] {
    return [...conventionAt(this.open, start).arguments, null].flatMap((register) => {
      const decision = this.decisionAt(start, register);
      return decision.kind === "unknown" ? [] : [{ register, decision }];
    });
  }

  /** What the other functions say about the values of one. */
  hints({ address, calls }: CodeFunction, flow: ValueFlow): Hints {
    const hints = new Map<Node, Hint[]>();
    const same = new Map<Node, Node>();
    const add = (node: Node | null, kind: Hint["kind"], arrival: Arrival | null) => {
      if (node && arrival) hints.set(node, [...(hints.get(node) ?? []), { ...arrival, kind }]);
    };
    for (const register of conventionAt(this.open, address).arguments) {
      const place = placeOf(address, register);
      const named = this.namedAt(address, register);
      if (named || !this.disagreements.has(place)) add(flow.start[register]!, named ? "named" : "fromCaller", named ?? valueOf(this.decisionAt(address, register)));
    }
    for (const { callee, convention, registers, result } of this.callsOf(calls, flow)) {
      for (const register of convention.arguments) {
        const needed = this.disagreements.has(placeOf(callee, register)) ? null : valueOf(this.needed.get(placeOf(callee, register)));
        const own = flow.start.indexOf(registers[register]!);
        if (needed && !(own >= 0 && this.named?.refuses(address, own as Register, needed.target))) add(registers[register]!, "needed", needed);
      }
      if (!this.disagreements.has(placeOf(callee, null))) add(result, "returned", valueOf(this.returned.get(placeOf(callee, null))));
      const parameter = this.returnedParameter.get(callee);
      if (result && parameter !== undefined) same.set(result, registers[parameter]!);
    }
    return { of: hints, same };
  }

  private *follow(): Generator<void, void> {
    const waiting = new Set<Address>();
    const visits = new Map<Address, number>();
    const addWithCallers = (start: Address) => {
      waiting.add(start);
      for (const step of this.callers.of(start).steps) waiting.add(step.function);
    };
    this.declared.forEach(addWithCallers);
    for (const start of this.named?.functions ?? []) waiting.add(start); // its callers come when it says something to them
    for (const start of waiting) {
      waiting.delete(start); // the set goes on with what is added again, so a function comes back when it has news
      const visited = this.visit(start);
      const count = (visits.get(start) ?? 0) + 1;
      visits.set(start, count);
      if (visited && count <= MAX_VISITS) {
        const { entry, flow, variables } = visited;
        const hints = this.hints(entry, flow);
        solveTypes(this.open, flow, variables, hints);
        for (const callee of this.giveToCallees(entry, flow)) waiting.add(callee);
        // A function with a signature says itself what it takes and returns.
        if (!this.open.signatures.describedAt(start) && this.tellCallers(start, flow, hints)) addWithCallers(start);
      }
      yield;
    }
  }

  /** Gives the types of the arguments to the functions without a signature. Says for which ones there was something new. */
  private giveToCallees({ address, calls }: CodeFunction, flow: ValueFlow): Address[] {
    return this.callsOf(calls, flow).filter(({ at, callee, convention, registers }) => {
      if (this.open.signatures.describedAt(callee)) return false;
      const isNew = convention.arguments.map((register) => {
        const place = placeOf(callee, register);
        const value = registers[register]!;
        const arrival = value.source.kind === "stackAddress" && this.hasTemporaries ? null : arrivalOf(value, address);
        const known = this.given.get(place) ?? new Map<Address, Arrival>();
        const before = known.get(at) ?? null;
        if (isSameArrival(before, arrival) || (arrival && !this.parameters.has(callee, register))) return false;
        if (arrival) known.set(at, arrival);
        else known.delete(at);
        this.given.set(place, known);
        this.checkAgreement(callee, register);
        return true;
      });
      return isNew.includes(true);
    }).map(({ callee }) => callee);
  }

  /** Keeps what the code of a function says about its own parameters and its result. Says whether there was something new. */
  private tellCallers(start: Address, flow: ValueFlow, { of: hints, same }: Hints): boolean {
    let hasNews = false;
    const keep = (decisions: Map<string, Decision<Arrival>>, register: Register | null, decision: Decision<Arrival>) => {
      const place = placeOf(start, register);
      if (isSameDecision(decisions.get(place) ?? UNKNOWN, decision)) return;
      decisions.set(place, decision);
      this.checkAgreement(start, register);
      hasNews = true;
    };
    const { arguments: own } = conventionAt(this.open, start);
    for (const register of own) {
      const node = flow.start[register]!;
      const named = this.namedAt(start, register);
      keep(this.needed, register, named ? { kind: "decided", value: named } : decideNeeded(neededBy(node, hints.get(node) ?? []).flatMap((each) => {
        const { target, origin } = each;
        return "at" in origin ? [{ target, origin, through: "through" in each ? each.through as Address : origin.at }] : [];
      })));
    }
    const results = [...flow.results.values()];
    // What only one caller says about the result is not true for the others. When it is a parameter, each call has its own.
    keep(this.returned, null, results.some(({ provenance }) => provenance?.isFromCaller) ? UNKNOWN : decideGiven(results.flatMap((node) => arrivalOf(node) ?? [])));
    const parameters = new Set(results.map((node) => flow.start.indexOf(originalOf(node, same))));
    const [parameter] = parameters;
    if (parameters.size === 1 && own.includes(parameter!) && !this.returnedParameter.has(start)) {
      this.returnedParameter.set(start, parameter!);
      hasNews = true;
    }
    return hasNews;
  }

  private decisionAt(start: Address, register: Register | null): Decision<Arrival> {
    const place = placeOf(start, register);
    if (register === null) return this.returned.get(place) ?? UNKNOWN;
    const named = this.namedAt(start, register);
    if (named) return { kind: "decided", value: named };
    const decision = decideParameter(this.needed.get(place) ?? UNKNOWN, decideGiven([...(this.given.get(place)?.values() ?? [])]));
    return decision.kind === "decided" && this.named?.refuses(start, register, decision.value.target) ? UNKNOWN : decision;
  }

  /** What the name of a function says about a parameter. It is what the source says, as a declaration of the user, which goes before it. */
  private namedAt(start: Address, register: Register): Arrival | null {
    const target = this.open.signatures.describedAt(start) ? null : this.named?.at(start, register);
    return target ? { target, origin: { kind: "name", at: start }, through: start } : null;
  }

  private checkAgreement(start: Address, register: Register | null): void {
    if (this.decisionAt(start, register).kind === "conflict") this.disagreements.add(placeOf(start, register));
  }

  private callsOf(calls: CodeFunction["calls"], flow: ValueFlow) {
    return calls.flatMap(({ from, to }) => {
      const call = flow.calls.get(from);
      if (to.kind !== "function" || !call) return [];
      const callee = this.open.functions.realStart(to.address);
      return [{ ...call, at: from, callee, convention: conventionAt(this.open, callee) }];
    });
  }

  private visit(start: Address): Visited | null {
    let visited = this.visited.get(start);
    if (visited === undefined) this.visited.set(start, visited = this.read(start));
    return visited;
  }

  /** null: it has no code of its own, or too much. */
  private read(start: Address): Visited | null {
    const { functions, debugFunctions, debug } = this.open;
    const entry = functions.at(start);
    if (entry?.kind !== "code" || hasTooMuchCode(entry)) return null;
    const flow = followValues(this.open, entry);
    return { entry, flow, variables: new LocalVariables(debugFunctions.get(start), debug.types, flow) };
  }
}

const valueOf = (decision: Decision<Arrival> | undefined) => (decision?.kind === "decided" ? decision.value : null);

/** Only records go from one function to another. A pointer to a number says little, and many functions take any pointer. */
function arrivalOf({ target, provenance }: Node, through: Address | null = null): Arrival | null {
  const origin = provenance?.origin;
  if (!target || !origin || !("at" in origin) || !isRecord(shapeOfTyped(target))) return null;
  return { target, origin, through: through ?? origin.at };
}

const isSameArrival = (a: Arrival | null, b: Arrival | null) => (a && b ? isSameRecord(a.target, b.target) && a.origin.kind === b.origin.kind : a === b);

function isSameDecision(a: Decision<Arrival>, b: Decision<Arrival>): boolean {
  if (a.kind === "conflict" && b.kind === "conflict") return true; // nothing goes on from either
  return a.kind === b.kind && isSameArrival(valueOf(a), valueOf(b));
}

/** The argument that a value is, through the functions that give it back. */
function originalOf(node: Node, same: ReadonlyMap<Node, Node>): Node {
  const seen = new Set([node]); // in a loop, two results can be each other
  for (const each of seen) if (same.has(each)) seen.add(same.get(each)!);
  return [...seen].at(-1)!;
}

/** Finds what the other functions learn from the declarations, in small steps. It needs all the functions of the image. */
export function* spreadDeclarations(open: OpenImage): Generator<void, void> {
  const { declarations } = open;
  const { described } = declarations;
  if (described.types === null) return;
  const imports = open.image.imports.filter((each) => each.slots.length > 0 && open.signatures.ofImport(each)?.origin === "header");
  const spread = new Spread(open, [...described.functions.keys(), ...imports.map(({ slots: [first] }) => first!)]);
  for (const _ of spread.run()) {
    yield;
    if (declarations.described !== described) return; // they changed meanwhile
  }
  declarations.spread = spread;
}
