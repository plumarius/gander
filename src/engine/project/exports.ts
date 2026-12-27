import type { Image, Import, ImageSymbol } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";

/** The type of a symbol of ELF for a thread variable. */
const THREAD_VARIABLE = 6;

/** Something that a library gives to other files. `address` is null when it is a thread variable, or another thing without an address. `threadOffset`: from the start of the thread variables of the library. */
interface Export { address: Address | null; threadOffset: bigint | null; version: ImageSymbol["version"] }

/** What a library gives to other files. */
export class Exports {
  private readonly byName = new Map<string, Export[]>();

  constructor({ symbols, details }: Image) {
    for (const { name, address, version, binding, table } of symbols) if (table === "dynamic" && binding !== "local") this.add(name, { address, threadOffset: null, version });
    for (const { name, table, type, value } of details.elf.otherSymbols) if (table === "dynamic") this.add(name, { address: null, threadOffset: type === THREAD_VARIABLE ? value : null, version: null });
  }

  /** The export that the system uses for an import. These are the rules of glibc. */
  find({ name, from }: Pick<Import, "name" | "from">): Export | undefined {
    const found = this.byName.get(name);
    if (from.kind === "named") return found?.find(({ version }) => version === null || version.name === from.version);
    // A program that asks for no version is from before the library had many, so the first one goes before the newest.
    return found?.find(({ version }) => version === null || version.isFirst) ?? found?.find(({ version }) => version!.isDefault);
  }

  private add(name: string, entry: Export): void {
    const known = this.byName.get(name);
    if (known) known.push(entry);
    else this.byName.set(name, [entry]);
  }
}
