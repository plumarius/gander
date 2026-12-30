import type { Image } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Code } from "../code/code.ts";
import type { Functions } from "../discovery/functions.ts";
import type { Memory } from "../memory.ts";
import type { PointerIndex } from "../uses/pointerIndex.ts";
import type { ClassInfo } from "./classInfo.ts";
import { namesOfClasses } from "./classNames.ts";
import { readItaniumClasses } from "./itanium/readClasses.ts";
import { readMicrosoftClasses } from "./microsoft/readClasses.ts";

/** The classes of C++ in an image. There are none until `Functions.discover` ends, because their tables are only known by the functions in them. */
export class Classes {
  private known: { classes: readonly ClassInfo[]; names: ReadonlyMap<Address, string>; byName: ReadonlyMap<string, readonly Address[]> } | null = null;

  constructor(private readonly image: Image, private readonly memory: Memory, private readonly pointers: PointerIndex, private readonly functions: Functions, private readonly code: Code) {}

  get all(): readonly ClassInfo[] {
    return this.read()?.classes ?? [];
  }

  /** The name that a class gives to an address, such as `vtable for Shape` or `Shape::`vftable'`. */
  nameAt(at: Address): string | null {
    return this.read()?.names.get(at) ?? null;
  }

  /** The names that classes give, with the addresses of each one. */
  get byName(): ReadonlyMap<string, readonly Address[]> {
    return this.read()?.byName ?? new Map();
  }

  private read() {
    if (this.known !== null || this.functions.result === null) return this.known;
    // Each one only finds what its compilers wrote. The format of the file does not say it, because MinGW makes files for Windows with the types of GCC.
    const classes = [readItaniumClasses, readMicrosoftClasses].flatMap((read) => read(this.image, this.memory, this.pointers, this.functions, this.code));
    const names = namesOfClasses(classes);
    const byName = Map.groupBy(names.keys(), (at) => names.get(at)!);
    return (this.known = { classes, names, byName });
  }
}
