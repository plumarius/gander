import { elfOf, type Image, type Import, type ImageSymbol, isThreadVariable, peOf } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";

/** Something that a library gives to other files. `address` is null when it is a thread variable, or another thing without an address. `threadOffset`: from the start of the thread variables of the library. */
interface Export { address: Address | null; threadOffset: bigint | null; version: ImageSymbol["version"] }

/** The same thing in another library, such as `RtlAllocateHeap` of `NTDLL.dll`. */
interface Forward { library: string; name: string }

/** A damaged library can give something to itself. */
const MAX_HOPS = 8;

/** The library that really has something, and its name there, when `library` only names another one. `exportsOf`: undefined for one that is not here. */
export function followForwarders(library: string, name: string, exportsOf: (library: string) => Exports | undefined): Forward {
  let found: Forward = { library, name };
  for (let hops = 0; hops < MAX_HOPS; hops++) {
    const next = exportsOf(found.library)?.forwarderOf(found.name);
    if (!next) break;
    found = next;
  }
  return found;
}

/** What a library gives to other files. */
export class Exports {
  private readonly byName = new Map<string, Export[]>();

  private readonly forwards = new Map<string, Forward>();
  /** The names of the numbers of a PE library. */
  private readonly numbered: ReadonlyMap<string, string>;

  constructor(image: Image) {
    const pe = peOf(image);
    this.numbered = pe?.numbered ?? new Map();
    for (const { name, to } of pe?.forwarders ?? []) {
      const dot = to.lastIndexOf(".");
      this.forwards.set(name, { library: `${to.slice(0, dot)}.dll`, name: to.slice(dot + 1) });
    }
    for (const { name, address, version, binding, table } of image.symbols) if (table === "dynamic" && binding !== "local") this.add(name, { address, threadOffset: null, version });
    for (const { name, table, type, value } of elfOf(image)?.otherSymbols ?? []) if (table === "dynamic") this.add(name, { address: null, threadOffset: isThreadVariable({ type }) ? value : null, version: null });
  }

  /** The export that the system uses for an import. These are the rules of glibc. */
  find({ name, from }: Pick<Import, "name" | "from">): Export | undefined {
    const found = this.byName.get(this.numbered.get(name) ?? name);
    if (from.kind === "named") return found?.find(({ version }) => version === null || version.name === from.version);
    // A program that asks for no version is from before the library had many, so the first one goes before the newest.
    return found?.find(({ version }) => version === null || version.isFirst) ?? found?.find(({ version }) => version!.isDefault);
  }

  /** The libraries that have what this one only names. The system loads each one when somebody asks for it. */
  get others(): Set<string> {
    return new Set(Array.from(this.forwards.values(), ({ library }) => library));
  }

  /** null: this library has it, or does not know it. */
  forwarderOf(name: string): Forward | null {
    return this.forwards.get(this.numbered.get(name) ?? name) ?? null;
  }

  private add(name: string, entry: Export): void {
    const known = this.byName.get(name);
    if (known) known.push(entry);
    else this.byName.set(name, [entry]);
  }
}
