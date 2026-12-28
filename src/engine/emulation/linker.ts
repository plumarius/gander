import { elfOf, type Image, type Import, WRITES_ADDRESS } from "../../loaders/index.ts";
import { type Address, address } from "../../shared/index.ts";
import { Exports } from "../project/exports.ts";
import type { EmulatedFile } from "./emulatedFile.ts";
import { importAddress } from "./layout.ts";

type Wanted = Pick<Import, "name" | "from">;

/** Where the program finds something that a file asks for. */
interface Found { file: EmulatedFile; at: bigint }

/** Finds what the files ask of each other, as the loader of the system does: the first file that has a name gives it to all. */
export class Linker {
  /** What no file has, in the order of `importAddress`. */
  readonly missing: Import[] = [];
  private readonly places = new Map<string, bigint>();
  private readonly exports: ReadonlyMap<EmulatedFile, Exports>;
  private readonly resolvers: ReadonlyMap<EmulatedFile, ReadonlySet<Address>>;

  constructor(private readonly files: readonly EmulatedFile[]) {
    this.exports = new Map(files.map((file) => [file, new Exports(file.open.image)]));
    this.resolvers = new Map(files.map((file) => [file, resolversOf(file.open.image)]));
  }

  /** The function or the data with a name. `after`: only in the files after this one. */
  find(wanted: Wanted, after: EmulatedFile | null = null): Found | null {
    for (const file of after ? this.files.slice(this.files.indexOf(after) + 1) : this.files) {
      const at = this.exports.get(file)!.find(wanted)?.address;
      // Without what it chooses, the function that chooses would run as if it were the real one.
      if (at != null && !file.chosen.has(at) && this.resolvers.get(file)!.has(at)) return null;
      if (at != null) return { file, at: file.toProgram(file.chosen.get(at) ?? at) };
    }
    return null;
  }

  /** The thread variable with a name. */
  findThreadVariable(name: string): Found | null {
    for (const file of this.files) {
      const offset = this.exports.get(file)!.find({ name, from: { kind: "any" } })?.threadOffset;
      if (offset != null && file.threadStart !== null) return { file, at: file.threadStart + offset };
    }
    return null;
  }

  /** The places that have an address of the file itself, and where the system writes another one: a file before it has the name too, or a function chooses the real one. */
  *replaced(file: EmulatedFile): Iterable<{ slot: Address; to: bigint }> {
    const { relocations, relocationSymbols } = elfOf(file.open.image)!;
    for (const { address: slot, type, symbol, addend } of relocations) {
      const name = relocationSymbols[symbol]?.name;
      if (!name || !WRITES_ADDRESS.has(type)) continue;
      const own = this.exports.get(file)!.find({ name, from: { kind: "any" } })?.address;
      if (own == null) continue;
      const found = this.find({ name, from: { kind: "any" } });
      if (found && (found.file !== file || file.chosen.has(own))) yield { slot, to: found.at + addend };
    }
  }

  /** The address that stands for something that no file has. */
  addMissing(wanted: Import): bigint {
    const key = `${wanted.kind} ${wanted.name}`;
    const known = this.places.get(key);
    if (known !== undefined) return known;
    const at = importAddress(this.missing.length);
    this.missing.push(wanted);
    this.places.set(key, at);
    return at;
  }
}

/** The functions that say which one the system has to use for a name. */
export function resolversOf({ choices, symbols }: Image): Set<Address> {
  // The other files can use the ones that the system does not call for this file.
  const given = symbols.filter(({ kind, table }) => kind === "resolver" && table === "dynamic");
  return new Set([...choices.map(({ resolver }) => resolver), ...given.map(({ address }) => address)]);
}

/** Where the program has something of a file. When a file before it has a variable with the same name, or a copy of it, all the code uses that one. */
export function placesOf(files: readonly EmulatedFile[], own: EmulatedFile): (at: Address) => Address {
  const linker = new Linker(files);
  const shared = own.open.image.symbols.filter(({ kind, table, binding }) => kind === "data" && table === "dynamic" && binding !== "local");
  return (at) => {
    const variable = shared.find((each) => at >= each.address && at < each.address + each.size);
    const found = variable && linker.find({ name: variable.name, from: { kind: "any" } });
    return found ? address(found.at + at - variable.address) : own.toProgram(at);
  };
}
