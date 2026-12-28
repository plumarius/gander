import type { DebugFunction, DebugInfo, Image, Import, TypeTable } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Functions } from "../discovery/functions.ts";
import type { KnownParts } from "../known/knownParts.ts";
import type { Names } from "../names.ts";
import { signatureText } from "../types/typeText.ts";
import type { DeclaredFunction, Declarations } from "../declarations/declarations.ts";
import { findLibcImports } from "./libc.ts";
import { type NameSignature, NameSignatures } from "./nameSignatures.ts";

/** The types that a function takes and returns, as its callers see them. */
export interface Signature {
  /** "name": the one of its symbol, which only Microsoft writes with all the types. */
  origin: DeclaredFunction["by"] | "debugInfo" | "library" | "name";
  function: DebugFunction;
  /** Where the types of the function are. */
  types: TypeTable;
  /** Which argument is the place for the result, when the name says that the caller gives one. Without it, the type of the result decides. */
  resultPlace?: number;
}

type FoundSignature = Signature | NameSignature;

/** What other names of a function have before it, as in `__isoc99_sscanf` and `__newlocale`. */
const PREFIX = /^__(?:isoc(?:99|23)_|(?=\w+(?:_l|locale)$))/;

/** What gander calls the libraries that have the functions of C. The one of Rust for musl has a copy of musl. */
const LIBC = new Set(["glibc", "musl", "uClibc", "dietlibc", "klibc", "Rust"]);

/** Decides the signature of each function. */
export class Signatures {
  private readonly ofLibc: ReadonlyMap<string, DebugFunction>;
  private readonly isFromLibc: (imported: Import) => boolean;
  private readonly named: NameSignatures;

  /** `libc`: null when nothing of the image is from there. */
  constructor(
    { imports, symbols }: Image, private readonly debug: DebugInfo, private readonly debugFunctions: ReadonlyMap<Address, DebugFunction>,
    private readonly libc: DebugInfo | null, private readonly functions: Functions, private readonly names: Names, private readonly known: KnownParts, private readonly declarations: Declarations,
  ) {
    this.ofLibc = new Map(libc?.functions.map((entry) => [entry.name!, entry]));
    this.isFromLibc = findLibcImports(imports);
    this.named = new NameSignatures(symbols, imports);
  }

  /**
   * The signature of the function that starts at an address. A stub has the one of what it jumps to.
   * null: also when the name says the types and not where the arguments are.
   */
  at(address: Address): Signature | null {
    return whenPlaced(this.find(address));
  }

  /** As `at`, without the names of symbols. They say less than the types that go from one function to another. */
  describedAt(address: Address): Signature | null {
    const found = this.find(address);
    return found?.origin === "name" ? null : found;
  }

  private find(address: Address): FoundSignature | null {
    const start = this.functions.realStart(address);
    const declared = this.declaredAt(start);
    if (declared?.origin === "user") return declared;
    const known = this.debugFunctions.get(start);
    if (known) return { origin: "debugInfo", function: { ...known, name: this.names.given(start) ?? known.name }, types: this.debug.types };
    const imported = this.functions.importAt(start);
    // Who declared it could read the name too.
    return (imported ? this.describedImport(imported) : this.ofKnown(start)) ?? declared ?? (imported ? this.namedImport(imported) : withName(this.named.at(start), () => this.names.ofFunction(start)));
  }

  /** What the user, an agent or a header said. ADR 0003 has the order of the sources. */
  private declaredAt(start: Address): Signature | null {
    const { functions, types } = this.declarations.described;
    const known = functions.get(start);
    return known ? { origin: known.by, function: { ...known.function, name: this.names.ofFunction(start) }, types: types! } : null;
  }

  ofImport(imported: Import): Signature | null {
    return whenPlaced(this.findImport(imported));
  }

  private findImport(imported: Import): FoundSignature | null {
    return this.describedImport(imported) ?? this.namedImport(imported);
  }

  private namedImport({ name, sourceName }: Import): NameSignature | null {
    return withName(this.named.of(name), () => sourceName);
  }

  private describedImport(imported: Import): Signature | null {
    const { name } = imported;
    const found = this.isFromLibc(imported) ? this.inLibc(name, name) : null;
    if (found) return found;
    const { headers, types } = this.declarations.described;
    const known = headers.get(name);
    return known ? { origin: "header", function: { ...known, name }, types: types! } : null;
  }

  /** The one of a function of libc that is inside the program. */
  private ofKnown(start: Address): Signature | null {
    const part = this.known.at(start);
    if (!part?.library || !LIBC.has(part.library.name)) return null;
    for (const name of part.names) {
      const found = this.inLibc(name, this.names.ofFunction(start));
      if (found) return found;
    }
    return null;
  }

  private inLibc(name: string, shown: string): Signature | null {
    const found = this.ofLibc.get(name) ?? this.ofLibc.get(name.replace(PREFIX, ""));
    return found ? { origin: "library", function: { ...found, name: shown }, types: this.libc!.types } : null;
  }

  /** As C declares it. */
  textAt(start: Address): string | null {
    return textOf(this.find(start));
  }

  textOfImport(imported: Import): string | null {
    return textOf(this.findImport(imported));
  }
}

const withName = (found: NameSignature | null, nameOf: () => string): NameSignature | null => found && { ...found, function: { ...found.function, name: nameOf() } };

const whenPlaced = (found: FoundSignature | null): Signature | null => (found && "isPlaced" in found && !found.isPlaced ? null : found);

const textOf = (signature: Signature | null) => signature && signatureText(signature.types, signature.function);
