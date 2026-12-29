import { type Address, address } from "../../shared/index.ts";
import { isIndexed } from "../discovery/numberReference.ts";
import { AFTER_ESCAPE, decodeText } from "../listing/reference.ts";
import type { OpenImage } from "../openImage.ts";
import { locate } from "../session/place.ts";
import type { CodeText } from "../texts/findCodeTexts.ts";
import { findUses, type Use } from "../uses/findUses.ts";
import { isUnmarkedPointer } from "../uses/unmarkedPointer.ts";

/** `code`: it is in the instructions and not in the data, and the address is the one of the first that has a part of it. */
export interface FoundString { address: Address; text: string; code: CodeText["how"] | null }

/** Shorter ones are most times numbers. The ones that something uses are only there for who looks for them. */
const MIN_STRING = 4;
/** In a large program, thousands of shorter ones are numbers, and nothing has their address. */
const MIN_UNUSED = 8;
/** A string without a zero at its end, or with this many places that something uses, is a row of strings. */
const MIN_PLACES = 4;

/**
 * The strings in the data and the texts in the code, in order of address. `wanted`: some text that they have, in any case. "" gives all of them, without the short ones that nothing uses. Who looks for `gc` also gets the strings with two or three letters.
 *
 * A string of C has a zero at the end, and the linker puts `open` inside of `reopen`, so both are strings. Rust and Go have
 * one string after another without zeros, and the length in another place. Each one ends there where something uses the next.
 */
export function findStrings(open: OpenImage, wanted: string): FoundString[] {
  const { image, memory, code } = open;
  const search = wanted.toLowerCase();
  const least = search === "" ? MIN_STRING : Math.min(MIN_STRING, Buffer.byteLength(search));
  const found: FoundString[] = [];
  for (const { address: start } of image.mappings) {
    const bytes = memory.read(start, Infinity);
    for (const { from, to } of printableIn(bytes, least)) {
      const at = address(start + BigInt(from));
      if (!code.isData(at) || memory.isFileTable(at) || memory.isWritten(at, to - from)) continue;
      const text = decodeText(bytes.subarray(from, to));
      if (text === null || !text.toLowerCase().includes(search) || (bytes[to] === 0 && isUnmarkedPointer(open, at))) continue;
      const used = usedIn(open, at, to - from);
      if (search === "" && text.length < MIN_UNUSED && used.length === 0) continue;
      const isTiny = to - from < MIN_STRING;
      if (isTiny && (bytes[to] !== 0 || used.length === 0)) continue;
      const places = used.filter((place) => place > 0 && isStartOfLetter(bytes[from + place]!));
      const isRow = bytes[to] !== 0 || places.length >= MIN_PLACES;
      const starts = isTiny && used[0] !== 0 ? places : [0, ...places];
      for (const [i, place] of starts.entries()) {
        const part = decodeText(bytes.subarray(from + place, isRow ? from + (starts[i + 1] ?? to - from) : to));
        if (part !== null && part.toLowerCase().includes(search)) found.push({ address: address(at + BigInt(place)), text: part, code: null });
      }
    }
  }
  const inCode = open.codeTexts.all().filter(({ text, parts }) => (text.length >= MIN_STRING || parts > 1) && text.toLowerCase().includes(search));
  if (inCode.length === 0) return found;
  return [...found, ...inCode.map(({ address, text, how }) => ({ address, text, code: how }))].sort((a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0));
}

/**
 * The code and the pointers that use a string. When nothing has its address, those of the variable that it is in, or of the byte
 * before it with its length, which is how Rust starts the text of `println!`.
 */
export function usesOfString(open: OpenImage, { address: at, text }: FoundString): Use[] {
  const own = findUses(open, { kind: "data", at, size: 1 });
  if (own.length > 0) return own;
  const before = address(at - 1n);
  if (open.memory.read(before, 1)[0] === Buffer.byteLength(text)) {
    const found = findUses(open, { kind: "data", at: before, size: 1 });
    if (found.length > 0) return found;
  }
  const place = locate(open, at);
  return place?.kind === "value" ? findUses(open, place) : own;
}

/** The places of a range that something uses, in order, as distances from its start. */
function usedIn({ code, memory, functions, pointers }: OpenImage, start: Address, size: number): number[] {
  const first = memory.offsetOf(start);
  if (first === null) return [];
  const places = new Set<number>();
  for (const use of functions.referencesTo(first, first + size)) {
    if (use.to === first || !isIndexed(code, memory, use)) places.add(use.to - first);
  }
  for (const { to } of pointers.to(first, first + size)) places.add(Number(to - start));
  return [...places].sort((a, b) => a - b);
}

/** The ranges of `least` bytes or more that only have letters of ASCII, spaces, and letters of UTF-8 with more than one byte. */
function* printableIn(bytes: Uint8Array, least: number): Generator<{ from: number; to: number }, void> {
  let from = 0;
  for (let at = 0; at <= bytes.length;) {
    const size = at < bytes.length ? sizeOfLetter(bytes, at) : 0;
    if (size > 0) {
      at += size;
      continue;
    }
    if (at - from >= least) yield { from, to: at };
    from = ++at;
  }
}

const isStartOfLetter = (byte: number) => byte < 0x80 || byte >= 0xc0;

/** 0: it is not a letter. */
function sizeOfLetter(bytes: Uint8Array, at: number): number {
  const byte = bytes[at]!;
  if (byte === 0x1b && at + 1 < bytes.length) return AFTER_ESCAPE.includes(String.fromCharCode(bytes[at + 1]!)) ? 1 : 0;
  if (byte < 0x80) return (byte >= 0x20 && byte < 0x7f) || byte === 0x09 || byte === 0x0a || byte === 0x0d ? 1 : 0;
  const size = byte >= 0xc2 && byte < 0xe0 ? 2 : byte >= 0xe0 && byte < 0xf0 ? 3 : byte >= 0xf0 && byte < 0xf5 ? 4 : 0;
  for (let i = 1; i < size; i++) if (at + i >= bytes.length || bytes[at + i]! >> 6 !== 2) return 0;
  return size;
}
