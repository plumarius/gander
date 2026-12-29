import type { TypeTable } from "../../loaders/index.ts";
import { type Address, address } from "../../shared/index.ts";
import { decodeText, describePointer, readTypedString, referenceText } from "../listing/reference.ts";
import type { OpenImage } from "../openImage.ts";
import { integerOf } from "../run/integers.ts";
import { integerText } from "./integerText.ts";
import type { ValueSource, ValueText } from "./valueSource.ts";

const POINTER_SIZE = 8;

/** The values that the variables have when the system loads the file. */
export class FileValues implements ValueSource {
  readonly types: TypeTable;
  /** More than any text that a program has. */
  readonly maxText = 2 ** 24;
  readonly maxLooks = 10_000;

  constructor(private readonly open: OpenImage) {
    this.types = open.debug.types;
  }

  get comments() {
    return this.open.edits.comments;
  }

  read(at: Address, size: number): Uint8Array<ArrayBuffer> {
    return this.open.memory.readLoaded(at, size);
  }

  isZero(at: Address, size: number): boolean {
    return this.open.memory.isZero(at, size);
  }

  describePointer(at: Address, isText: boolean): ValueText {
    const { open } = this;
    const imported = open.functions.importInSlot(at);
    if (imported) return { kind: "import", text: `import ${imported.sourceName}`, to: null };
    const to = address(integerOf(this.read(at, POINTER_SIZE)));
    if (!open.memory.mappingOf(to) || !this.isPointer(at)) return { kind: "number", text: integerText(to), to: null };
    const reference = describePointer(open, to);
    // The type says that there is text, so one letter is enough.
    const text = (reference.kind === "address" || reference.kind === "inside") && isText ? readTypedString(open, to) : null;
    if (text !== null) return { kind: "string", text, to };
    return { kind: reference.kind, text: reference.kind === "string" ? reference.text : referenceText(reference), to };
  }

  readText(at: Address, count: number): ValueText | null {
    if (!this.isPointer(at)) return null;
    const to = address(integerOf(this.read(at, POINTER_SIZE)));
    const bytes = this.open.memory.read(to, Math.min(count, this.maxText));
    const text = count > 0 && bytes.length === count ? decodeText(bytes) : null;
    return text === null ? null : { kind: "string", text, to };
  }

  private isPointer(at: Address): boolean {
    return this.open.image.fixedAddress || this.open.memory.hasPointer(at);
  }
}
