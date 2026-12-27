import { CHOSEN, type ElfDetails, elfOf, type ElfRelocation, type Image, nameRelocation, type NamedRelocation, RELATIVE, WRITES_ADDRESS } from "../../loaders/index.ts";
import { type Address, address } from "../../shared/index.ts";
import type { Memory } from "../memory.ts";

/** The types whose result is in `Image.pointers`, when it is an address of this image. */
const WRITES_POINTER = new Set([...WRITES_ADDRESS, RELATIVE]);

export interface Relocation extends NamedRelocation {
  address: Address;
  addend: bigint;
  /** The address of this image that it writes, or that says what to write. null: the symbol says it. */
  to: Address | null;
  /** The bytes that gander shows have what it writes. */
  isDone: boolean;
}

/** What the file asks the loader, or the linker in the case of an object, to write in the memory. */
export class Relocations {
  /** By address, and those of one address in the order of the file. null: nobody asked yet. */
  private sorted: readonly ElfRelocation[] | null = null;
  private mostBytes = 0;

  /** null: the file is of another format, which only has `Image.pointers`. */
  private readonly elf: ElfDetails | null;

  constructor(private readonly image: Image, private readonly memory: Memory) {
    this.elf = elfOf(image);
  }

  /** In the order of the file. The loader does those of one table in that order, and a later one can change what an earlier one wrote. */
  get count(): number {
    return this.elf?.relocations.length ?? 0;
  }

  slice(start: number, end: number): Relocation[] {
    return this.elf?.relocations.slice(start, end).map((each) => this.describe(each)) ?? [];
  }

  /** Those that write some byte of a range. */
  in(at: Address, size: number): Relocation[] {
    const sorted = (this.sorted ??= this.sort());
    let [low, high] = [0, sorted.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sorted[middle]!.address + BigInt(this.mostBytes) <= at) low = middle + 1;
      else high = middle;
    }
    const found: Relocation[] = [];
    for (; low < sorted.length && sorted[low]!.address < at + BigInt(size); low++) {
      const relocation = this.describe(sorted[low]!);
      if (relocation.address + BigInt(relocation.size ?? 1) > at) found.push(relocation);
    }
    return found;
  }

  /** Those of `in` that the loader does when the program starts. An object has none: gander did the work of the linker, and its bytes are the result. */
  ofLoader(at: Address, size: number): Relocation[] {
    return this.image.type === "object" ? [] : this.in(at, size);
  }

  private describe(relocation: ElfRelocation): Relocation {
    const { address: at, type, addend } = relocation;
    const named = nameRelocation(this.elf!, relocation);
    return {
      ...named, address: at, addend, to: type === RELATIVE || type === CHOSEN ? address(BigInt.asUintN(64, addend)) : null,
      isDone: this.image.type === "object" || (WRITES_POINTER.has(type) && this.memory.hasPointer(at)),
    };
  }

  private sort(): readonly ElfRelocation[] {
    const { elf } = this;
    if (!elf) return [];
    for (const each of elf.relocations) this.mostBytes = Math.max(this.mostBytes, nameRelocation(elf, each).size ?? 1);
    return [...elf.relocations].sort((a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0));
  }
}
