import { type ImageSymbol, type NamedSignature, readSignature } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import { signatureText } from "../types/typeText.ts";
import type { Signature } from "./signatures.ts";

/** `isPlaced`: false when the name does not say if the caller gives a place for the result, which moves all the arguments. */
export interface NameSignature extends Signature { origin: "name"; isPlaced: boolean }

/** The signatures in the names of symbols. Only those of Microsoft have all the types. */
export class NameSignatures {
  private readonly symbols: ReadonlyMap<Address, readonly string[]>;
  private readonly known = new Map<string, NamedSignature | null>();

  constructor(symbols: readonly ImageSymbol[]) {
    const functions = symbols.filter(({ kind, name }) => kind === "function" && name.startsWith("?"));
    this.symbols = new Map([...Map.groupBy(functions, ({ address }) => address)].map(([address, same]) => [address, same.map(({ name }) => name)]));
  }

  /** null: no name says it, or they do not all say the same. The linker can put functions with equal code at one address. */
  at(start: Address): NameSignature | null {
    const [first, ...others] = this.symbols.get(start) ?? [];
    const found = first === undefined ? null : this.of(first);
    return found && others.every((other) => isSame(this.of(other), found)) ? found : null;
  }

  /** Without the name that gander shows. */
  of(name: string): NameSignature | null {
    let known = this.known.get(name);
    if (known === undefined) this.known.set(name, known = readSignature(name));
    if (!known) return null;
    const { hasObject, hasResultPlace, returns, parameters, variadic, types } = known;
    return {
      origin: "name", isPlaced: hasResultPlace !== null, types, ...(hasResultPlace ? { resultPlace: Number(hasObject) } : {}),
      function: {
        name: null, ranges: [], declared: null, returns, results: [], variadic, locals: [],
        parameters: parameters.map((type, i) => ({ name: hasObject && i === 0 ? "this" : null, type, places: [], scope: null })),
      },
    };
  }
}

const isSame = (one: NameSignature | null, other: NameSignature) => one !== null && signatureText(one.types, one.function) === signatureText(other.types, other.function);
