import type { Register } from "../../decoder/index.ts";
import type { TypeTable } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import { conventionAt } from "../inference/convention.ts";
import { startsWith } from "../inference/evidence.ts";
import { nameOfType, type Typed } from "../inference/typed.ts";
import type { Node } from "../inference/node.ts";
import type { ValueFlow } from "../inference/valueFlow.ts";
import type { OpenImage } from "../openImage.ts";
import { FunctionNames, lastPart, matchRecords, type Named, targetOf } from "./functionNames.ts";
import { isUsed, type Parameters } from "./parameters.ts";

/**
 * Parameters that take one general register: numbers, pointers and references, also to a function. The compiler writes no other type in this way.
 * A pointer to a method takes two, and a function in `Holder<void (*)(int)>` says nothing about the `Holder`.
 */
const IN_REGISTER = /^(bool|char|signed char|unsigned char|short|unsigned short|int|unsigned int|long|unsigned long|long long|unsigned long long|wchar_t|char(8|16|32)_t)$|^(?!.*::\*\)).*[*&]( const)?$|^[^<(]*\((\*|&)\)[([]/;
const IN_VECTOR = /^(float|double)$/;
/** A type that is not a class, or a short name of the library such as `std::string`. */
const NOT_CLASS = /^(void|bool|char(8|16|32)_t|wchar_t|float|double|long double|((un)?signed )?(char|short|int|long|long long|__int128)|std::\w+)$/;
/** Numbers where a pointer does not fit. */
const SMALL = /^(bool|(un)?signed char|char(8|16|32)?(_t)?|(unsigned )?(short|int)|wchar_t)$/;
/** GCC knows that these give back their first argument. */
const GIVES_BACK = /^(__)?(mem(cpy|move|set)|strn?(cpy|cat))(_chk)?$/;

/** A name of C++ says that a function has the address of a record in a register. */
export interface NamedRecord { register: Register; target: Typed }

/** What the names of functions of C++ say about the records that somebody declared. */
export class NamedRecords {
  private readonly found = new Map<Address, readonly NamedRecord[]>();
  /** The class at the start of each one that comes from others. null: nothing says which one. */
  private readonly firstBases: ReadonlyMap<string, string | null>;
  private readonly refused = new Map<string, boolean>();
  private readonly names: FunctionNames;
  private readonly recordOf: (name: string) => Typed | null;
  /** The last part of the names of the classes that can be a declared record. */
  private readonly classes: ReadonlySet<string>;

  constructor(private readonly open: OpenImage, { types, written }: { types: TypeTable; written: ReadonlySet<string> }, private readonly flowAt: (start: Address) => ValueFlow | null) {
    this.names = new FunctionNames(open, types);
    this.recordOf = matchRecords(this.names.inImage, types, written, this.names.classes);
    this.classes = new Set([...this.names.classes].map(lastPart));
    const byType = new Map(this.names.inImage.map(({ typeInfo, name }) => [typeInfo, name]));
    // MSVC puts a base with virtual functions before one without them, also when the source has them in the other order.
    this.firstBases = new Map(this.names.inImage.flatMap(({ name, bases, base }) => {
      const first = bases && ((base !== null && byType.get(base)) || bases[0]);
      return first === undefined ? [] : [[name, first] as const];
    }));
  }

  /**
   * Finds the records in the names: `Shape::grow(Square const&)` has a `Shape` in rdi and a `Square` in rsi. Most names do
   * not say if a method is static, or if the caller gives in rdi the place for the result. The code says it, and when it
   * does not, the function is left out. Works in small steps.
   */
  *find(parameters: Parameters): Generator<void, void> {
    for (const [start, named] of this.names.withDeclared()) {
      const texts = named.prototype?.parameters ?? [];
      const own = this.recordOf(named.scope);
      if (!own && !texts.some((text) => this.recordOf(targetOf(text)))) continue;
      const { language, arguments: registers, byPosition } = conventionAt(this.open, start);
      const flow = language === "C" ? this.flowAt(start) : null;
      const first = flow && firstParameter(named, flow, registers, byPosition ?? false, this.canHaveHiddenPlace(start, flow));
      yield;
      if (first === null) continue;
      const records: NamedRecord[] = own && first.object !== null ? [{ register: registers[first.object]!, target: own }] : [];
      for (const [index, register] of registers.slice(first.parameter ?? registers.length).entries()) {
        const text = byPosition ? texts[index] ?? null : parameterAt(texts, index);
        if (text === null || text === "unknown") break;
        const target = this.recordOf(targetOf(text));
        if (target) records.push({ register, target });
      }
      // The compiler can leave anything in a register that the function does not use.
      const used = records.filter(({ register }) => parameters.has(start, register));
      if (used.length > 0) this.found.set(start, used);
    }
  }

  get functions(): Iterable<Address> {
    return this.found.keys();
  }

  at(start: Address, register: Register): Typed | null {
    return this.found.get(start)?.find((each) => each.register === register)?.target ?? null;
  }

  /**
   * Whether the name says that a register has something else, such as another class. A name that does not prove where the
   * parameters are can still say that none of them is this record. The first part of a class is at the same address, so it can be there.
   */
  refuses(start: Address, register: Register, target: Typed): boolean {
    const plain = lastPart(nameOfType(target).replace(/^const /, ""));
    const key = `${start} ${register} ${plain}`;
    let isRefused = this.refused.get(key);
    if (isRefused === undefined) this.refused.set(key, isRefused = this.look(start, register, target, plain));
    return isRefused;
  }

  private look(start: Address, register: Register, target: Typed, plain: string): boolean {
    const named = this.classes.has(plain) ? this.names.at(start) : null;
    const flow = named?.prototype ? this.flowAt(start) : null;
    if (!named?.prototype || !flow) return false;
    const { scope, isVirtual, isForBase, prototype: { proof, hasResultPlace, parameters } } = named;
    const { arguments: registers, byPosition } = conventionAt(this.open, start);
    const index = registers.indexOf(register);
    if ((isForBase || hasResultPlace === "afterObject") && index > 0) return false;
    const objects = scope === "" || proof === "static" ? [0] : isVirtual || proof !== null ? [1] : [0, 1];
    const canHavePlace = () => proof !== "constructor" && this.canHaveHiddenPlace(start, flow);
    const places = hasResultPlace === "afterObject" ? [0] : hasResultPlace !== null ? [Number(hasResultPlace)] : canHavePlace() ? [0, 1] : [0];
    return places.every((place) => objects.every((object) => {
      // The compiler of Microsoft has the place for the result after the object, and GCC before it, also on Windows.
      const [ofObject, ofPlace] = hasResultPlace !== null ? [0, object] : [place, 0];
      if (index < 0 || (place === 1 && index === ofPlace)) return false;
      if (object === 1 && index === ofObject) return !this.canHave(scope, plain, target);
      const text = byPosition ? parameters[index - place - object] ?? null : parameterAt(parameters, index - place - object);
      if (text === null || SMALL.test(text)) return true;
      return targetOf(text) !== "" && !this.canHave(targetOf(text), plain, target);
    }));
  }

  private canHave(name: string, plain: string, target: Typed): boolean {
    if (NOT_CLASS.test(name) || lastPart(name) === plain) return true;
    const known = this.recordOf(name);
    if (known && startsWith(known, target)) return true;
    const names = new Set([name]);
    for (const each of names) {
      const first = this.firstBases.get(each);
      if (first === null) return true;
      if (first !== undefined) names.add(first);
    }
    return [...names].some((each) => lastPart(each) === plain);
  }

  /**
   * Whether the caller can give in the first register the place for the result. Such a function always gives it back, but a method can also give
   * back its object. A function that ends in a jump to another one does not show what it gives back.
   */
  private canHaveHiddenPlace(start: Address, flow: ValueFlow): boolean {
    // All that it can give back, on any path. What it wrote on the stack is not always known, so a value from there can be any other.
    const first = this.open.code.calls.arguments[0]!;
    const results = new Set(flow.results.values());
    const stacks = new Set(Array.from(flow.steps.values(), ({ stack }) => stack));
    const entry = this.open.functions.at(start);
    const given = new Map<Node | null, Node>((entry?.kind === "code" ? entry.calls : []).flatMap(({ from, to }) => {
      const names = to.kind === "import" ? [to.import.name] : to.kind === "function" ? this.names.namesAt(this.open.functions.realStart(to.address)) : null;
      const call = names && (names.length === 0 || names.some((name) => GIVES_BACK.test(name))) ? flow.calls.get(from) : null;
      return call ? [[call.result, call.registers[first]!] as const] : [];
    }));
    for (const node of results) {
      if (node.source.kind === "stackSlot" || (node.source.kind === "load" && stacks.has(node.source.base))) return true;
      if (flow.beforeCall.has(node)) results.add(flow.beforeCall.get(node)!);
      if (given.has(node)) results.add(given.get(node)!);
      if (node.source.kind === "oneOf") for (const value of node.source.values) results.add(value);
    }
    return results.size === 0 || results.has(flow.start[first]!);
  }
}

/** The parameter in one of the general registers, from the first one with a parameter. null: there are not so many. "unknown": it could be in any place. */
function parameterAt(texts: readonly string[], index: number): string | null {
  for (const text of texts) {
    if (IN_VECTOR.test(text)) continue;
    if (!IN_REGISTER.test(text)) return "unknown";
    if (index-- === 0) return text;
  }
  return null;
}

/**
 * The places of the object and of the first parameter in the registers of the arguments. null: there is none, or it is not known.
 * When a method can have a place for its result, only a register more than those of its parameters shows it.
 * It must use that register itself, because what it calls also gets the ones that nobody wrote.
 */
function firstParameter({ scope, isVirtual, prototype, isForBase }: Named, flow: ValueFlow, registers: readonly Register[], byPosition: boolean, canHaveHiddenPlace: boolean): { object: number | null; parameter: number | null } | null {
  const object = scope === "" || prototype?.proof === "static" ? null : 0;
  // Only names of Microsoft say it, and there the place for the result comes after the object.
  if (prototype?.hasResultPlace === "afterObject") return { object, parameter: null };
  if (prototype && prototype.hasResultPlace !== null) return { object, parameter: Number(object !== null) + Number(prototype.hasResultPlace) };
  const texts = prototype?.parameters;
  const count = byPosition ? texts?.length ?? null : texts?.every((text) => IN_REGISTER.test(text) || IN_VECTOR.test(text)) ? texts.filter((text) => IN_REGISTER.test(text)).length : null;
  const readsAfter = (more: number) => {
    const register = count === null ? undefined : registers[count + more];
    return register !== undefined && isUsed(flow, registers, register);
  };
  // The constructor for a class that comes from this one can also get a table, before its parameters.
  if (prototype?.proof === "constructor") return { object: 0, parameter: isForBase ? null : 1 };
  if (canHaveHiddenPlace) {
    if (object === null) return readsAfter(0) ? { object, parameter: 1 } : null;
    return readsAfter(1) ? { object: 1, parameter: 2 } : null;
  }
  if (object === null) return { object, parameter: 0 };
  return isVirtual || prototype?.proof === "method" || readsAfter(0) ? { object, parameter: 1 } : null;
}
