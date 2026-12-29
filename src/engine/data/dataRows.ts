import type { Mapping } from "../../loaders/index.ts";
import { type Address, address } from "../../shared/index.ts";
import { describeAddress, describePointer, readString, type Reference } from "../listing/reference.ts";
import type { OpenImage } from "../openImage.ts";
import { isUnmarkedPointer } from "../uses/unmarkedPointer.ts";
import type { Relocation } from "../relocations/relocations.ts";

const POINTER_SIZE = 8;
/** A number that is the address of this many letters is a pointer. */
const SURE_STRING = 4;

/** Bytes of memory, for one line of the screen. */
export interface DataRow {
  /** The address of the first byte. */
  address: Address;
  /** The empty columns before it, when the memory starts in the middle of a row. */
  skip: number;
  bytes: Uint8Array<ArrayBuffer>;
  /** How many of the bytes are in the file. The system fills the others with zeros. */
  inFile: number;
  /** What the file has there. null: the same bytes. */
  fileBytes: Uint8Array | null;
  /** Those that write some of the bytes when the program starts. */
  relocations: readonly Relocation[];
  section: string | null;
  /** The things with a name that start in the row. */
  names: readonly { at: Address; name: string }[];
  pointers: readonly { at: Address; reference: Reference }[];
  comments: readonly { at: Address; comment: string }[];
}

/** How many rows a mapping has, and the one with an address, when each row has `width` bytes. */
export function placeOfRow(mapping: Pick<Mapping, "address" | "size">, width: number, at: Address): { index: number; total: number } {
  const start = startOfRow(mapping.address, width);
  const end = mapping.address + mapping.size;
  const inside = at < mapping.address ? mapping.address : at >= end ? end - 1n : at;
  return { index: Number((inside - start) / BigInt(width)), total: Number((end - 1n - start) / BigInt(width)) + 1 };
}

export function createDataRow(open: OpenImage, mapping: Mapping, width: number, index: number): DataRow {
  const firstColumn = startOfRow(mapping.address, width) + BigInt(index * width);
  const skip = Math.max(0, Number(mapping.address - firstColumn));
  const start = address(firstColumn + BigInt(skip));
  const size = Math.min(width - skip, Number(mapping.address + mapping.size - start));
  return { skip, ...describeData(open, start, size) };
}

/** Bytes that are all in one mapping, and what gander knows about each one. */
export function describeData(open: OpenImage, start: Address, size: number): Omit<DataRow, "skip"> {
  const { image, memory, names, edits } = open;
  const bytes = memory.readLoaded(start, size);
  const inFile = memory.read(start, size);
  const addresses = Array.from(bytes, (_, i) => address(start + BigInt(i)));
  return {
    address: start, bytes, inFile: inFile.length,
    fileBytes: Buffer.from(inFile).equals(bytes.subarray(0, inFile.length)) ? null : inFile,
    relocations: open.relocations.ofLoader(start, size),
    section: image.sections.find((section) => section.address !== null && start >= section.address && start < section.address + section.size)?.name ?? null,
    names: addresses.flatMap((at) => {
      const name = names.at(at);
      return name === null ? [] : { at, name };
    }),
    pointers: addresses.flatMap((at) => {
      const reference = pointerAt(open, at);
      return reference ? { at, reference } : [];
    }),
    comments: addresses.flatMap((at) => {
      const edit = edits.comments.get(at);
      return edit ? { at, comment: edit.value! } : [];
    }),
  };
}

/** The bytes of the thing at an address: what its symbol says, or a pointer, or a string with its zero. */
export function sizeOfData(open: OpenImage, at: Address): number {
  const variable = open.variables.at(at);
  const size = variable?.address === at ? variable.size : open.names.sizeAt(at);
  if (size !== null) return size;
  if (pointerAt(open, at)) return POINTER_SIZE;
  const text = open.code.isData(at) ? readString(open, at) : null;
  if (text !== null) return new TextEncoder().encode(text).length + 1;
  return isUnmarkedPointer(open, at) ? POINTER_SIZE : 1;
}

/** What the pointer at an address points to. null: there is no pointer. */
function pointerAt(open: OpenImage, at: Address): Reference | null {
  const { image, memory, names, functions } = open;
  const imported = functions.importInSlot(at);
  if (imported) return { kind: "import", import: imported };
  if (memory.hasPointer(at)) return describePointer(open, memory.readPointer(at)!);
  // The system does not write pointers in an image that never moves, so only the value can say it.
  if (!image.fixedAddress || at % 8n !== 0n || memory.isFileTable(at)) return null;
  const to = memory.readPointer(at);
  if (to === null) return null;
  const isText = open.code.isData(to) && readString(open, to, SURE_STRING) !== null;
  return functions.has(to) || names.at(to) !== null || isText ? describeAddress(open, to) : null;
}

const startOfRow = (at: bigint, width: number) => at - (at % BigInt(width));
