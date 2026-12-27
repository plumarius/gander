import type { CoverageRange, Image, Mapping, Pointer } from "../../loaders/index.ts";
import { type References, referencesBetween, sortReferences } from "../discovery/references.ts";
import type { Memory } from "../memory.ts";

const POINTER_SIZE = 8;
const MIN_TEXT = 4;
const HIGH_WORD = 2n ** 32n;

/** Finds the pointers in the data by what they point to. */
export class PointerIndex {
  private known: References | null = null;

  constructor(private readonly image: Image, private readonly memory: Memory) {}

  /** The place of each pointer and what it points to, in order of the second. */
  get sorted(): References {
    return this.known ??= sortReferences([this.marked(), this.unmarked()]);
  }

  /** Uses the pointers that this found in the same file at another time. */
  restore(sorted: References): void {
    this.known = sorted;
  }

  /** The pointers to a range of `Memory.offsetOf`. */
  *to(start: number, end: number): Generator<Pick<Pointer, "at" | "to">, void> {
    for (const { from, to } of referencesBetween(this.sorted, start, end)) yield { at: this.memory.addressOf(from), to: this.memory.addressOf(to) };
  }

  /** The ones that the system writes. */
  private marked(): References {
    return Uint32Array.from(this.image.pointers.flatMap(({ at, to }) => {
      const pair = [this.memory.offsetOf(at), this.memory.offsetOf(to)];
      return pair.includes(null) ? [] : (pair as number[]);
    }));
  }

  /** Nothing marks the pointers of an image that never moves, so these are all the aligned values that are an address. */
  private unmarked(): References {
    const { fixedAddress, mappings, coverage } = this.image;
    if (!fixedAddress) return new Uint32Array();
    const parts = Map.groupBy(mappings.flatMap((mapping) => splitByHighWord(mapping, this.memory.offsetOf(mapping.address))).sort((a, b) => a.low - b.low), ({ high }) => high);
    const tables = coverage.filter(({ kind }) => kind === "decoded");
    const found: number[] = [];
    for (const mapping of mappings) if (!mapping.permissions.execute) this.findIn(mapping, parts, tables, found);
    return Uint32Array.from(found);
  }

  private findIn({ address: start, source }: Mapping, parts: ReadonlyMap<number, readonly Part[]>, tables: readonly CoverageRange[], found: number[]): void {
    const first = this.memory.offsetOf(start);
    if (!source || first === null) return;
    const bytes = this.memory.read(start, Number(source.size));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const inFile = Number(source.offset);
    let table = 0;
    // There can be a hundred million values, so nothing here makes an object or a bigint for each one.
    const ends = tables.map(({ offset, size }) => Number(offset + size) - inFile);
    const starts = tables.map(({ offset }) => Number(offset) - inFile);
    for (let i = Number(-start & 7n); i + POINTER_SIZE <= bytes.length; i += POINTER_SIZE) {
      const near = parts.get(view.getUint32(i + 4, true));
      if (!near) continue;
      const low = view.getUint32(i, true);
      const part = partAt(near, low);
      if (!part) continue;
      while (table < ends.length && ends[table]! <= i) table++;
      if (isEndOfText(bytes, i)) continue;
      // The tables of the file format, such as the relocations, are not data of the program.
      if (table === ends.length || i < starts[table]!) found.push(first + i, part.first + low - part.low);
    }
  }
}

const isLetter = (byte: number | undefined) => byte !== undefined && byte >= 0x20 && byte < 0x7f;

/** The last letters of a text and the zeros after them, as `EAD` in `NOT_DEAD`, are a small address. The 4 bytes before a real pointer are almost never letters. */
function isEndOfText(bytes: Uint8Array, at: number): boolean {
  let end = at;
  while (isLetter(bytes[end])) end++;
  if (end === at || end >= at + POINTER_SIZE) return false;
  for (let i = end; i < at + POINTER_SIZE; i++) if (bytes[i] !== 0) return false;
  for (let i = 1; i <= MIN_TEXT; i++) if (!isLetter(bytes[at - i])) return false;
  return true;
}

/** The addresses of a mapping that have the same upper 32 bits, and the offset of the first one. */
interface Part { high: number; low: number; end: number; first: number }

/** `parts` are in order. The dump of a process can have thousands. */
function partAt(parts: readonly Part[], low: number): Part | null {
  let start = 0;
  let end = parts.length;
  while (start < end) {
    const middle = (start + end) >> 1;
    if (parts[middle]!.low <= low) start = middle + 1;
    else end = middle;
  }
  const part = parts[start - 1];
  return part && low < part.end ? part : null;
}

function splitByHighWord({ address, size }: Mapping, first: number | null): Part[] {
  const parts: Part[] = [];
  if (first === null) return parts;
  // `offsetOf` stops at 4 GB. A damaged file can say that a mapping has much more.
  const last = address + (size < HIGH_WORD - BigInt(first) ? size : HIGH_WORD - BigInt(first));
  for (let start: bigint = address; start < last;) {
    const next = (start / HIGH_WORD + 1n) * HIGH_WORD;
    const end = next < last ? next : last;
    const low = Number(start % HIGH_WORD);
    parts.push({ high: Number(start / HIGH_WORD), low, end: low + Number(end - start), first: first + Number(start - address) });
    start = end;
  }
  return parts;
}
