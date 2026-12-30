import type { Instruction } from "../../decoder/index.ts";
import type { Import } from "../../loaders/index.ts";
import { type Address, address, hex } from "../../shared/index.ts";
import { TABLE_HEADER } from "../classes/itanium/readClasses.ts";
import type { Switch } from "../discovery/function.ts";
import { numberIn, numberReference } from "../discovery/numberReference.ts";
import type { OpenImage } from "../openImage.ts";
import { floatRead } from "./floatRead.ts";
import { isUnmarkedPointer } from "../uses/unmarkedPointer.ts";
import { insideVariable } from "../values/insideVariable.ts";

/** What an instruction or a pointer in the data points to. */
export type Reference =
  | { kind: "import"; import: Import }
  | { kind: "function"; address: Address; name: string }
  | { kind: "symbol"; address: Address; name: string }
  /** After the start of a variable. */
  | { kind: "inside"; address: Address; name: string }
  | { kind: "string"; address: Address; text: string }
  | { kind: "address"; address: Address }
  /** A number with a fraction, in data that never changes. */
  | { kind: "number"; address: Address; text: string }
  | { kind: "switch"; switch: Switch };

/** What there is at an address, without looking at who uses it. */
export type PlaceReference = Exclude<Reference, { kind: "number" }>;

/** Like `describeAddress`, for what is surely an address. A plain number can be in the middle of a large variable by chance. */
export function describePointer(open: OpenImage, to: Address): PlaceReference {
  const reference = describeAddress(open, to);
  const name = reference.kind === "address" ? insideVariable(open, to) : null;
  return name === null ? reference : { kind: "inside", address: to, name };
}

export function describeAddress(open: OpenImage, to: Address): PlaceReference {
  const at = open.functions.functionInSlot(to) ?? open.functions.realStart(to);
  const imported = open.functions.importInSlot(at) ?? open.functions.importAt(at);
  if (imported) return { kind: "import", import: imported };
  if (open.functions.partOf(at) === at) return { kind: "function", address: at, name: open.names.ofFunction(at) };
  // Objects point to the first function of the table of their class. The compiler of Microsoft also gives its name to that place.
  const name = open.names.at(at) ?? tableName(open, address(at - TABLE_HEADER));
  if (name !== null) return { kind: "symbol", address: at, name };
  const text = open.code.isData(at) ? readString(open, at) : null;
  return text === null ? { kind: "address", address: at } : { kind: "string", address: at, text };
}

/** Another thing can end where the table starts, and then the address has the name of that one, such as `__fini_array_end`. */
function tableName({ names, classes }: OpenImage, table: Address): string | null {
  return [names.at(table), classes.nameAt(table)].find((name) => name?.startsWith("vtable for ")) ?? null;
}

/** What an instruction reads, writes or takes the address of. */
export function describeUsed(open: OpenImage, instruction: Instruction, at: Address, mnemonic: string): Reference {
  const reference = describePointer(open, at);
  const number = reference.kind === "address" || reference.kind === "string" ? floatRead(open, instruction, mnemonic) : null;
  return number ? { kind: "number", ...number } : reference;
}

/** What the number in an instruction points to, when it is an address. In `lea rax, [0x402010]` it is the place itself, which `memory` has. */
export function describeNumber(open: OpenImage, instruction: Instruction): Reference | null {
  const { code, functions, memory } = open;
  const number = numberIn(instruction, memory);
  if (number === null || number === instruction.memory) return null;
  const to = numberReference(instruction, code, memory) ?? (functions.has(number) ? number : null);
  return to === null ? null : describeAddress(open, to);
}

export function referenceText(reference: Reference): string {
  switch (reference.kind) {
    case "import": return `import ${reference.import.sourceName}`;
    case "function": return reference.name;
    case "symbol": return reference.name;
    case "inside": return reference.name;
    case "string": return JSON.stringify(reference.text);
    case "address": return hex(reference.address);
    case "number": return `${reference.text} at ${hex(reference.address)}`;
    case "switch": return `switch with ${countCases(reference.switch)} cases${reference.switch.size === "inferred" ? " (inferred)" : ""}`;
  }
}

/** How many values have their own place. Some entries of a table go where all other values go. */
export const countCases = ({ targets, otherwise }: Switch) => targets.filter((to) => to !== otherwise).length;

/** With the address of a place inside of a variable, because its name does not always work as one: `0x5637d8 (sc.files)`. */
export const placedText = (reference: Reference) => (reference.kind === "inside" ? `${hex(reference.address)} (${reference.name})` : referenceText(reference));

/** Short enough for formats such as "%d" and "rb". */
const MIN_STRING = 2;
const MAX_STRING = 4096;
/** More texts of one letter in a row are a text with two bytes for each letter. */
const MAX_LETTERS = 8;

/** Text that a program can read: printable, long enough, and with a zero byte at the end. The bytes of an address are not text. Without a `minimum`, one letter can be text too. */
export function readString(open: OpenImage, at: Address, minimum?: number): string | null {
  const text = readTypedString(open, at, minimum ?? 1);
  if (text === null || (minimum === undefined && text.length < MIN_STRING && !isOneLetter(open, at))) return null;
  return isUnmarkedPointer(open, at) ? null : text;
}

/**
 * A text of one letter, such as "/". A number such as 0x2f has the same bytes, and the start of a text with two bytes for each letter too. But compilers put
 * the texts one after the other without space, so another text of more letters comes after it, also when there are more of one letter in between.
 * At the end of all the texts there is only the one before, and then an odd address says that it is not a number.
 */
function isOneLetter(open: OpenImage, at: Address): boolean {
  if (open.memory.canChange(at)) return false;
  let next = address(at + 2n);
  for (let count = 0; count < MAX_LETTERS; count++, next = address(next + 2n)) {
    const text = readTypedString(open, next, 1);
    if (text !== null && text.length >= MIN_STRING) return true;
    if (text === null) return count === 0 && at % 2n === 1n && /[\x20-\x7e\n]\0?$/.test(lettersAt(open, address(at - 2n), 2));
  }
  return false;
}

const lettersAt = ({ memory }: OpenImage, at: Address, size: number) => Buffer.from(memory.read(at, size)).toString("latin1");

/** Like `readString`, for a place where a type says that there is text. */
export function readTypedString({ memory }: OpenImage, at: Address, minimum = 0): string | null {
  const data = memory.read(at, MAX_STRING);
  const end = data.indexOf(0);
  if (end < minimum || memory.isWritten(at, end + 1)) return null;
  return decodeText(data.subarray(0, end));
}

/** What goes after an escape in the codes for colors and keys of a terminal, such as `\x1b[31m`. Any other control letter is more often in data than in text. */
export const AFTER_ESCAPE = "[]()O";
const NOT_TEXT = /(?![\t\r\n]|\x1b[[\]()O])[\p{Cc}\p{Co}\p{Cn}\ufffd]/u;

/** null: the bytes are not text that people read. */
export function decodeText(bytes: Uint8Array): string | null {
  const text = new TextDecoder().decode(bytes);
  return NOT_TEXT.test(text) ? null : text;
}
