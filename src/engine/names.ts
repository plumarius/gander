import type { DebugInfo, Image, Import } from "../loaders/index.ts";
import { type Address, address } from "../shared/index.ts";
import type { Classes } from "./classes/classes.ts";
import type { Edits } from "./edits/edits.ts";
import type { Functions } from "./discovery/functions.ts";
import type { KnownParts } from "./known/knownParts.ts";
import { compareNames } from "./orderNames.ts";

/** Such as `main+0x12`, or `0x4020-8`. */
const PLACE = /^(.+)([+-])(0x[0-9a-f]+|\d+)$/i;
const PREFERENCE = { global: 0, weak: 1, local: 2 };

/** The names of addresses, and the addresses of names. */
export class Names {
  private readonly byAddress = new Map<Address, string>();
  private readonly sizes = new Map<Address, number>();
  /** The addresses of `sizes`, in order. null: nobody asked yet. */
  private starts: readonly Address[] | null = null;
  private readonly byName = new Map<string, Address[]>();
  /** The names of symbols that are not like the ones in the source. Only somebody who copies one looks for it. */
  private readonly byEncodedName = new Map<string, Address[]>();

  private readonly imports: Image["imports"];
  private readonly sections: Image["sections"];

  constructor(debug: DebugInfo, { symbols, imports, sections }: Pick<Image, "symbols" | "imports" | "sections">, private readonly functions: Functions, private readonly edits: Edits, private readonly known: KnownParts, private readonly classes: Classes) {
    this.sections = sections;
    this.imports = imports;
    for (const { name, ranges } of debug.functions) if (name !== null) this.add(name, ranges[0]!.start);
    for (const { name, places: [first] } of debug.globals) if (name !== null && first?.place.kind === "address") this.add(name, first.place.address);
    for (const [address, same] of Map.groupBy(symbols, ({ address }) => address)) if (!this.byAddress.has(address)) this.byAddress.set(address, same.reduce((a, b) => (compareNames(a, b) <= 0 ? a : b)).sourceName);
    for (const { name, sourceName, address } of [...symbols].sort((a, b) => PREFERENCE[a.binding] - PREFERENCE[b.binding])) {
      this.add(sourceName, address);
      if (name !== sourceName) addTo(this.byEncodedName, name, address);
    }
    for (const { address, size } of symbols) if (size > 0n) this.sizes.set(address, Number(size));
  }

  /**
   * The name of an address. The one that the user or an agent gave comes first, then the name in the source,
   * as in `Shape::area`, then the one of a global symbol, then the one in a library that has the same code, and then
   * the one that a class gives, as in `Shape::virtual_2`. `main` has its name also without symbols. A stub has the name of what it jumps to.
   */
  at(at: Address): string | null {
    const real = this.functions.realStart(at);
    return this.given(real) ?? this.byAddress.get(real) ?? (this.functions.importAt(at) ?? this.functions.importInSlot(at))?.sourceName ?? this.known.at(real)?.name ?? this.classes.nameAt(real) ?? (this.unnamedMain === real ? "main" : null);
  }

  /** `main`, when nothing else has that name. */
  private get unnamedMain(): Address | null {
    const { main } = this.functions;
    return main === null || this.byAddress.has(main) || this.byName.has("main") || this.givenTo("main").length > 0 ? null : main;
  }

  /** The name that the user or an agent gave to an address. */
  given(at: Address): string | null {
    return this.edits.names.get(at)?.value ?? null;
  }

  /** How many bytes the file says that the thing at an address has. */
  sizeAt(at: Address): number | null {
    return this.sizes.get(at) ?? null;
  }

  /** The last thing with a size that starts at an address or before it, when it has the address too. */
  sizedAt(at: Address): { address: Address; size: number } | null {
    const starts = (this.starts ??= [...this.sizes.keys()].sort((a, b) => (a < b ? -1 : 1)));
    let [low, high] = [0, starts.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (starts[middle]! <= at) low = middle + 1;
      else high = middle;
    }
    if (low === 0) return null;
    const found = starts[low - 1]!;
    const size = this.sizes.get(found)!;
    return at < found + BigInt(size) ? { address: found, size } : null;
  }

  /** The name to show of a function, or of a part of one. Without a name they get their address, as in `sub_401000` and `main.cold_402000`. */
  ofFunction(at: Address): string {
    const name = this.at(at);
    if (name !== null) return name;
    const start = this.functions.partOf(at) === at ? this.functions.startOf(at)! : at;
    return start === at ? `sub_${at.toString(16)}` : `${this.ofFunction(start)}.cold_${at.toString(16)}`;
  }

  /**
   * The addresses that text such as `main`, `0x401000` or `sub_401000` can mean, or a place as the answers have it, such as
   * `main+0x12` or `.data+0x40`. A section is where it starts. As everywhere, a number without `0x` is decimal.
   */
  find(text: string): Address[] {
    const named = [...this.givenTo(text), ...(this.byName.get(text) ?? this.byEncodedName.get(text) ?? this.known.byName.get(text) ?? this.classes.byName.get(text) ?? (text === "main" && this.unnamedMain !== null ? [this.unnamedMain] : []))];
    const imports = this.imports.filter(({ name, sourceName }) => name === text || sourceName === text);
    let stubs = imports.flatMap((imported) => this.functions.stubsOfImport(imported));
    // The code can call an import without a stub, and then only the place of its address is known.
    if (named.length + stubs.length === 0) stubs = imports.flatMap(({ slots }) => slots.slice(0, 1));
    if (named.length + stubs.length > 0) return [...new Set([...named, ...stubs])];
    const number = /^(?:0x|sub_|.*\.cold_)([0-9a-f]+)$/i.exec(text);
    if (number) return [address(BigInt(`0x${number[1]}`))];
    if (/^\d+$/.test(text)) return [address(BigInt(text))];
    const sections = this.sections.flatMap(({ name, address }) => (name === text && address !== null ? [address] : []));
    if (sections.length > 0) return sections;
    const [, start, sign, distance] = PLACE.exec(text) ?? [];
    if (start === undefined) return [];
    return this.find(start).map((at) => at + BigInt(distance!) * (sign === "-" ? -1n : 1n)).filter((at) => at >= 0n).map(address);
  }

  /** The names of symbols that are not like the ones in the source, such as `_ZNK5Shape4areaEv`. */
  *encoded(): Generator<[name: string, addresses: readonly Address[]], void> {
    yield* this.byEncodedName;
    for (const imported of this.imports) if (imported.name !== imported.sourceName) yield [imported.name, this.placesOf(imported)];
  }

  /** All names as the source has them, with the addresses of each one. */
  *all(): Generator<[name: string, addresses: readonly Address[]], void> {
    for (const { value, address } of this.edits.names.values()) yield [value!, [address]];
    yield* this.byName;
    for (const [at, { name }] of this.known.all) if (!this.byAddress.has(at)) yield [name, [at]];
    for (const [name, addresses] of this.classes.byName) {
      const unnamed = addresses.filter((at) => !this.byAddress.has(at) && this.known.at(at) === null);
      if (unnamed.length > 0) yield [name, unnamed];
    }
    if (this.unnamedMain !== null) yield ["main", [this.unnamedMain]];
    const stubs = new Map(this.functions.stubs());
    for (const [{ sourceName }, addresses] of stubs) yield [sourceName, addresses];
    for (const imported of this.imports) if (imported.slots.length > 0 && !stubs.has(imported) && !this.byName.has(imported.sourceName)) yield [imported.sourceName, imported.slots.slice(0, 1)];
  }

  /** Its stubs, or the place of its address when it has none. */
  placesOf(imported: Import): readonly Address[] {
    const stubs = this.functions.stubsOfImport(imported);
    return stubs.length > 0 ? stubs : imported.slots.slice(0, 1);
  }

  private givenTo(name: string): Address[] {
    return Array.from(this.edits.names.values()).filter(({ value }) => value === name).map(({ address }) => address);
  }

  private add(name: string, at: Address): void {
    if (!this.byAddress.has(at)) this.byAddress.set(at, name);
    addTo(this.byName, name, at);
  }
}

function addTo(names: Map<string, Address[]>, name: string, at: Address): void {
  const known = names.get(name);
  if (!known) names.set(name, [at]);
  else if (!known.includes(at)) known.push(at);
}
