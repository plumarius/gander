import { asOtherCompilers, type ImageSymbol, type Prototype, readPrototypes, type TypeTable } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import type { ClassInfo } from "../classes/classInfo.ts";
import { isRecord, shapeOfTyped, type Typed } from "../inference/typed.ts";
import type { OpenImage } from "../openImage.ts";

/** `Shape*`, `Shape const&`: the address of a record. */
const TO_RECORD = /^(.*?[^*& ])( const)?(\*|&&?)( const)?$/;

const ANONYMOUS = "(anonymous namespace)";

/** What says where the parameters of a function are: its name, or only that a class has it in its table of virtual functions. */
export interface Named { scope: string; isVirtual: boolean; prototype: Prototype | null; isForBase: boolean }

/** The class in `Shape const&`. "": it is not a pointer to one. */
export const targetOf = (text: string) => TO_RECORD.exec(text)?.[1] ?? "";

/** The names of the functions of C++, and what they say. */
export class FunctionNames {
  /** The classes in the names that have the one of a declared record. */
  readonly classes: ReadonlySet<string>;
  /** The classes of the image, with their names as the prototypes have them. */
  readonly inImage: readonly ClassInfo[];
  private readonly nameInPrototypes: ReadonlyMap<string, string>;
  private readonly symbols: ReadonlyMap<Address, readonly ImageSymbol[]>;
  private readonly prototypes: Map<string, Prototype>;
  private readonly declared: ReadonlySet<string>;
  private readonly lengths: ReadonlySet<number>;

  constructor(private readonly open: OpenImage, types: TypeTable) {
    const { image, classes } = open;
    this.inImage = classes.all.map((entry) => (entry.abi === "microsoft" ? { ...entry, name: asOtherCompilers(entry.name), bases: entry.bases?.map(asOtherCompilers) ?? null } : entry));
    this.nameInPrototypes = new Map(classes.all.map(({ name }, index) => [name, this.inImage[index]!.name]));
    this.declared = new Set([...recordsOf(types).keys()].map(lastPart));
    this.lengths = new Set([...this.declared].map(({ length }) => length));
    this.symbols = Map.groupBy(image.symbols.filter(({ kind }) => kind === "function"), ({ address }) => address);
    // The others are most of a large program.
    this.prototypes = readPrototypes(image.symbols.filter(({ kind, name }) => kind === "function" && /^(_Z|\?)/.test(name) && this.hasDeclared(name)).map(({ name }) => name));
    const names = [...this.prototypes.values()].flatMap(({ scope, parameters }) => [scope, ...parameters.map(targetOf)]);
    this.classes = new Set([...names, ...this.inImage.map(({ name }) => name)].filter((name) => this.declared.has(lastPart(name))));
  }

  /** The functions with a name that has the one of a declared record. */
  *withDeclared(): Generator<[Address, Named]> {
    for (const [at, symbols] of this.symbols) {
      const named = symbols.some(({ name }) => this.prototypes.has(name)) ? this.at(at) : null;
      if (named) yield [at, named];
    }
    const written = new Set(this.open.image.symbols.map(({ address }) => address));
    // When the table of its base is not here, a function of a class can be one of the base.
    const tables = new Map(this.inImage.map(({ typeInfo, table }) => [typeInfo, table]));
    const isWhole = new Map(this.inImage.map(({ name, bases, base }) => [name, bases?.length === 0 || (base !== null && tables.get(base) != null)]));
    for (const at of new Set(this.inImage.flatMap(({ virtual }) => virtual))) {
      const scope = at === null || written.has(at) ? null : this.tableOf(at);
      if (scope !== null && isWhole.get(scope) && this.declared.has(lastPart(scope))) yield [at!, { scope, isVirtual: true, prototype: null, isForBase: false }];
    }
  }

  /** null: the names do not say it, or not all the same. The linker can put functions with equal code at one address. */
  at(start: Address): Named | null {
    const symbols = this.symbols.get(start) ?? [];
    const scope = this.tableOf(start);
    // A function that only jumps to another one has nothing of its own to look at. When the compiler knows all the callers of a function, it can
    // give it `shape->width` in the place of `shape`, and the symbol keeps its name. One in a table of virtual functions has callers that it does not know.
    const isOwn = scope === null && symbols.some(({ binding, isHidden, name }) => binding === "local" && !isHidden && !name.endsWith(".localalias"));
    if (isOwn || this.open.functions.realStart(start) !== start) return null;
    const [prototype, ...others] = symbols.map(({ name }) => this.prototypeOf(name));
    if (!prototype || !others.every((other) => Bun.deepEquals(other, prototype))) return null;
    return { scope: prototype.scope, isVirtual: scope === prototype.scope, prototype, isForBase: symbols.every(({ name }) => /^_Z.*CI?[24]/.test(name)) };
  }

  namesAt(start: Address): string[] {
    return (this.symbols.get(start) ?? []).map(({ name }) => name);
  }

  private prototypeOf(name: string): Prototype | null {
    if (!this.prototypes.has(name)) for (const [read, prototype] of readPrototypes([name])) this.prototypes.set(read, prototype);
    return this.prototypes.get(name) ?? null;
  }

  /** The class with the function in its table. */
  private tableOf(at: Address): string | null {
    const name = /^(.*)::virtual_\d+$/.exec(this.open.classes.nameAt(at) ?? "")?.[1];
    return name === undefined ? null : this.nameInPrototypes.get(name) ?? null;
  }

  private hasDeclared(encoded: string): boolean {
    // `?area@Shape@@QEBAHPEAUBox@@@Z`: `@` ends each name, and letters for its type can be before it.
    if (encoded.startsWith("?")) return encoded.split("@").some((part) => [...this.lengths].some((length) => this.declared.has(part.slice(-length))));
    return [...encoded.matchAll(/\d{1,3}(?!\d)/g)].some(({ 0: size, index }) => {
      const from = index + size.length;
      // The first digits can be of something else.
      return Array.from(size, (_, skip) => Number(size.slice(skip))).some((length) => this.declared.has(encoded.slice(from, from + length)));
    });
  }
}

/**
 * The record for the name of a class. C has no namespaces, so the `struct Shape` that somebody wrote is also `gfx::Shape` when the functions have no
 * other `Shape`. A record of a header has only its own name: `struct option` of `getopt.h` is not `cfg::option`.
 * A template is never one: `Box<int>` and `Box<char>` have different members. Each file has its own classes without a name for the namespace.
 */
export function matchRecords(classes: readonly ClassInfo[], types: TypeTable, written: ReadonlySet<string>, names: ReadonlySet<string>): (name: string) => Typed | null {
  const known = recordsOf(types);
  const byLast = Map.groupBy([...names].filter((name) => !name.endsWith(">")), lastPart);
  const isOne = (name: string) => {
    if (!name.includes(ANONYMOUS)) return true;
    const [type, ...others] = new Set(classes.flatMap((each) => (each.name === name ? [each.typeInfo] : [])));
    return type != null && others.length === 0;
  };
  return (name) => {
    const last = lastPart(name);
    const found = known.get(name) ?? (written.has(last) && byLast.get(last)?.length === 1 && !name.endsWith(">") ? known.get(last) : null);
    return found && isOne(name) ? found : null;
  };
}

/** The records with members, by name. In C it can be the one of a `typedef`. */
function recordsOf(types: TypeTable): Map<string, Typed> {
  const found = new Map<string, Typed>();
  for (const id of types.ids) {
    const type = types.get(id);
    const shape = shapeOfTyped({ types, id });
    if (!("name" in type) || type.name === null || !isRecord(shape) || shape.kind === "union" || shape.size === null) continue;
    if (!found.has(type.name) || (type.kind !== "alias" && types.get(found.get(type.name)!.id).kind === "alias")) found.set(type.name, { types, id });
  }
  return found;
}

/** `Shape` for `gfx::Shape`, and `Box` for `gfx::Box<gfx::Shape>`. */
export function lastPart(name: string): string {
  let [depth, end, from] = [0, name.length, 0];
  for (let at = name.length - 1; at >= 0; at--) {
    if (name[at] === ">") depth++;
    else if (name[at] === "<" && --depth === 0 && end === name.length) end = at;
    else if (depth === 0 && name[at] === ":") {
      from = at + 1;
      break;
    }
  }
  return name.slice(from, end);
}
