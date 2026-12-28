import { type Image, withSourceNames } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Functions } from "../discovery/functions.ts";
import type { Memory } from "../memory.ts";
import { chooseLibraries, LEAST } from "./chooseLibraries.ts";
import type { Library } from "./library.ts";
import { type Match, Matcher } from "./matcher.ts";
import { Program } from "./program.ts";
import type { LibraryInfo, Shelf } from "./shelf.ts";

/** A function or a variable whose name a library says. */
export interface KnownPart {
  kind: "code" | "data";
  /** The one to show, as the source has it. */
  name: string;
  /** Also the one to show, as the symbols of the library have it. */
  names: readonly string[];
  /** The one that it comes from. null: a library uses it and does not have it, such as `main`. */
  library: LibraryInfo | null;
  by: Match["by"];
}

const NOTHING: ReadonlyMap<Address, KnownPart> = new Map();

/** The functions and variables of libraries that the linker copied into the program, for the places without a name in the file. */
export class KnownParts {
  private restored: (() => ReadonlyMap<Address, KnownPart> | null) | null = null;
  private found: ReadonlyMap<Address, KnownPart> | null = null;
  private names: ReadonlyMap<string, Address[]> | null = null;

  /** `shelves`: with the libraries to look for. */
  constructor(private readonly image: Image, private readonly memory: Memory, private readonly functions: Functions, private readonly shelves: readonly Shelf[]) {}

  /** Nothing until `discover` ends: it needs all the functions. */
  get all(): ReadonlyMap<Address, KnownPart> {
    if (this.found) return this.found;
    // All the libraries are for Linux.
    if (this.shelves.length === 0 || !this.functions.result || this.image.platform.system !== "linux") return NOTHING;
    this.found = this.restored?.() ?? null;
    if (this.found) return this.found;
    this.isNew = true;
    return (this.found = this.find());
  }

  at(address: Address): KnownPart | null {
    return this.all.get(address) ?? null;
  }

  /** The addresses of each name, also of the ones that are not shown. */
  get byName(): ReadonlyMap<string, readonly Address[]> {
    if (this.names) return this.names;
    const names = new Map<string, Address[]>();
    for (const [address, { name, names: others }] of this.all) for (const each of new Set([name, ...others])) names.set(each, [...(names.get(each) ?? []), address]);
    if (this.found) this.names = names;
    return names;
  }

  /** They were not saved. */
  isNew = false;

  /** `read` gives what `all` was at another time, for the same file and the same shelves. */
  restore(read: () => ReadonlyMap<Address, KnownPart> | null): void {
    this.restored = read;
  }

  private find(): ReadonlyMap<Address, KnownPart> {
    const { image, functions } = this;
    const named = new Set(image.symbols.map(({ address }) => address));
    const starts = functions.addresses(0, functions.count);
    const unnamed = starts.filter((start) => !named.has(start));
    const program = new Program(image, this.memory);
    const { learned, usual } = chooseLibraries(program, unnamed, this.shelves);
    const libraries = [...learned, ...usual];
    if (libraries.length === 0) return NOTHING;
    const all = [...new Matcher(program, starts, libraries, (at) => functions.realStart(at)).find()];
    // The start of a function can be the same as in a library that is not there, so the libraries have fewer functions now.
    const sizes = Map.groupBy(all.filter(([, { isProof }]) => isProof), ([, { library }]) => library.name);
    const isThere = (library: Library) => learned.includes(library) || (sizes.get(library.name)?.length ?? 0) >= LEAST;
    const found = all.filter(([address, { library }]) => !named.has(address) && isThere(library));
    const shown = withSourceNames(found.map(([, { names }]) => ({ name: names[0]! })));
    const infos = new Map(libraries.map((library) => [library, { name: library.name, version: library.version }]));
    return new Map(found.map(([address, { names, library, isOutside, by }], i) => [address, { name: shown[i]!.sourceName, names, library: isOutside ? null : infos.get(library)!, by, kind: functions.has(address) ? "code" : "data" }]));
  }
}
