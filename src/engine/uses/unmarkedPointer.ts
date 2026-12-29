import { type Address, address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";

const POINTER_SIZE = 8;
/** Also what names, formats and paths have, as in `.so`, `%ld` and `a-z`. */
const USUAL = /^[\w.%+:,*/-]+\0*$/;
/** The place can also be inside of a text: the linker uses the end of `libfoo.so` for `.so`. */
const END_OF_TEXT = /[\x20-\x7e\n]\0?$/;

/**
 * The bytes at an address are a pointer, although they look like text. In a program that never moves nothing marks the pointers, and 0x406450 is also `Pd@`.
 * But a large program can also have 0x636261, which is `abc`. So usual letters, or what is just after another text, need something more: a function that starts there,
 * or a pointer next to them that also goes to data, or to code of the same function. The text `int` can be just before the table of a switch.
 */
export function isUnmarkedPointer(open: OpenImage, at: Address): boolean {
  const { code, functions } = open;
  const to = targetAt(open, at);
  if (to === null) return false;
  if (functions.has(to) || !(isUsual(open, at) || isAfterText(open, at))) return true;
  const start = functions.startOf(to);
  return [address(at - BigInt(POINTER_SIZE)), address(at + BigInt(POINTER_SIZE))].some((place) => {
    const other = targetAt(open, place);
    // `Sun` and `Mon` in a table of short names are not pointers because of each other.
    if (other === null || isUsual(open, place)) return false;
    return code.isData(to) ? code.isData(other) : start !== null && start === functions.startOf(other);
  });
}

/** null: the value there is not an address, or the file marks its pointers, as an object does. */
function targetAt({ image, memory }: OpenImage, at: Address): Address | null {
  if (!image.fixedAddress || image.type === "object" || at % BigInt(POINTER_SIZE) !== 0n || memory.isFileTable(at)) return null;
  const to = memory.readPointer(at);
  return to !== null && memory.mappingOf(to) !== null ? to : null;
}

const isUsual = (open: OpenImage, at: Address) => USUAL.test(lettersAt(open, at, POINTER_SIZE));
const isAfterText = (open: OpenImage, at: Address) => END_OF_TEXT.test(lettersAt(open, address(at - 2n), 2));
const lettersAt = ({ memory }: OpenImage, at: Address, size: number) => Buffer.from(memory.read(at, size)).toString("latin1");
