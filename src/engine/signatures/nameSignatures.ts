import { type ImageSymbol, type Import, type NamedSignature, readSignature } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import { signatureText } from "../types/typeText.ts";
import type { Signature } from "./signatures.ts";

/** `isPlaced`: false when the name does not say all that the caller gives, such as a place for the result, which moves the arguments. */
export interface NameSignature extends Signature { origin: "name"; isPlaced: boolean }

/** The signatures in the names of symbols. Only those of Microsoft have all the types. */
export class NameSignatures {
  private readonly symbols: ReadonlyMap<Address, readonly string[]>;
  private readonly known = new Map<string, NamedSignature | null>();

  /** How the names of the constructors start whose class has a virtual base. */
  private readonly withVirtualBase: readonly string[];

  constructor(symbols: readonly ImageSymbol[], imports: readonly Import[]) {
    const functions = symbols.filter(({ kind }) => kind === "function");
    // Only such a class has a table of its virtual bases, `??_8Shape@@7B@`, and a destructor for them, `??_DShape@@QEAAXXZ`.
    const classes = [...symbols, ...imports].flatMap(({ name }) => {
      const [, ofTable, ofDestructor] = /^\?\?_(?:8(.+)@@7B|D(.+)@@[A-Z]EAAXXZ$)/.exec(name) ?? [];
      return ofTable ?? ofDestructor ?? [];
    });
    this.withVirtualBase = [...new Set(classes)].map((name) => `??0${name}@@`);
    this.symbols = new Map([...Map.groupBy(functions, ({ address }) => address)].map(([address, same]) => [address, same.map(({ name }) => name)]));
  }

  symbolsAt(start: Address): readonly string[] {
    return this.symbols.get(start) ?? [];
  }

  /** null: no name says it, or they do not all say the same. The linker can put functions with equal code at one address. */
  at(start: Address): NameSignature | null {
    const [first, ...others] = this.symbolsAt(start);
    const found = first === undefined ? null : this.of(first);
    return found && others.every((other) => isSame(this.of(other), found)) ? found : null;
  }

  /** Without the name that gander shows. */
  of(name: string): NameSignature | null {
    let known = this.known.get(name);
    if (known === undefined) this.known.set(name, known = readSignature(name));
    if (!known) return null;
    const { hasObject, hasResultPlace, returns, parameters, variadic, types } = known;
    // The compiler gives such a constructor one more number, and its name does not say it.
    const hasHiddenNumber = name.startsWith("??0") && this.withVirtualBase.some((start) => name.startsWith(start));
    return {
      origin: "name", isPlaced: hasResultPlace !== null && !hasHiddenNumber, types, ...(hasResultPlace ? { resultPlace: Number(hasObject) } : {}),
      function: {
        name: null, ranges: [], declared: null, returns, results: [], variadic, locals: [],
        parameters: parameters.map((type, i) => ({ name: hasObject && i === 0 ? "this" : null, type, places: [], scope: null })),
      },
    };
  }
}

const isSame = (one: NameSignature | null, other: NameSignature) => one !== null && signatureText(one.types, one.function) === signatureText(other.types, other.function);
