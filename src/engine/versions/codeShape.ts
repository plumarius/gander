import type { Instruction } from "../../decoder/index.ts";
import type { CodeFunction } from "../discovery/function.ts";
import { readFunction } from "../listing/instructions.ts";
import { readString } from "../listing/reference.ts";
import type { OpenImage } from "../openImage.ts";
import { type Address, address } from "../../shared/index.ts";
import { SourceLines, textWithoutBuild } from "./sourceLines.ts";

/** An address outside of the function that an instruction uses. `index`: which instruction. */
export interface OuterReference { index: number; to: Address }

/** The code of a function without what changes when the linker moves things. */
export interface CodeShape {
  /** Where each instruction starts, as `Code` counts. */
  positions: readonly number[];
  /** A hash of each instruction, without the addresses outside of the function. The text of a string and the name of an import count. */
  hashes: Uint32Array;
  /** The general registers that each instruction changes, with one bit for each. */
  writes: readonly number[];
  references: readonly OuterReference[];
  /** Which instructions each jump inside goes to, with all the cases of a switch in order. -1: it is not the start of one. */
  jumps: ReadonlyMap<number, readonly number[]>;
  /** The same for two functions with the same instructions. */
  key: string;
}

/** The hash of all the instructions that only give the line of the source. */
const SOURCE_LINE = 1;
const PRIME = 0x01000193;
export const mix = (hash: number, value: number) => Math.imul(hash ^ value, PRIME);

export function shapeOf(open: OpenImage, entry: CodeFunction): CodeShape {
  const { code } = open;
  const positions: number[] = [];
  const hashes: number[] = [];
  const writes: number[] = [];
  const references: OuterReference[] = [];
  const isInside = (at: Address) => entry.ranges.some(({ address, size }) => at >= address && at < address + BigInt(size));
  const inner: [index: number, to: readonly Address[]][] = [];
  const cases = new Map(entry.switches.map(({ from, targets }) => [from, targets]));
  const lines = new SourceLines(open.code.calls);
  for (const piece of readFunction(code, entry)) {
    if (piece.kind !== "instruction") continue;
    const { instruction } = piece;
    const target = targetOf(open, instruction) ?? threadVariableIn(open, instruction);
    const isOuter = target !== null && !isInside(target);
    const isJump = target !== null && "to" in instruction.flow; // a jump inside has another distance when the code between changes
    const at = code.addressOf(instruction.offset);
    const bytes = isJump ? withLongOpcode(code.bytes(instruction.offset, instruction.size)) : code.bytes(instruction.offset, instruction.size);
    const [from, to] = isOuter || isJump ? fieldOf(address(at + BigInt(instruction.size)), bytes, target) : [0, 0];
    let hash = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) if (i < from || i >= to) hash = mix(hash, bytes[i]!);
    const content = isOuter ? contentOf(open, target) : "";
    if (isOuter) {
      hash = mix(hash, textHash(content));
      references.push({ index: positions.length, to: target });
    }
    const targets = isJump && !isOuter ? [target] : cases.get(at);
    if (targets) inner.push([positions.length, targets]);
    positions.push(instruction.offset);
    hashes.push(hash >>> 0);
    writes.push(instruction.writes);
    const line = lines.read(hashes.length - 1, instruction, content.startsWith("text ") ? content.slice(5) : null);
    if (line !== null) hashes[line] = SOURCE_LINE;
  }
  let [low, high] = [0x811c9dc5, 0x9747b28c];
  hashes.forEach((hash, index) => {
    low = mix(low, hash);
    high = mix(high ^ (high >>> 13), hash ^ (index + 1));
  });
  const indexes = new Map(positions.map((position, i) => [position, i]));
  const jumps = new Map(inner.map(([index, targets]) => [index, targets.map((to) => indexes.get(code.positionOf(to) ?? -1) ?? -1)]));
  for (const [from, targets] of jumps) for (const to of targets) {
    low = mix(low, to - from);
    high = mix(high ^ (high >>> 13), low);
  }
  return { positions, hashes: Uint32Array.from(hashes), writes, references, jumps, key: `${positions.length} ${low >>> 0} ${high >>> 0}` };
}

/** How many instructions a run has. Shorter ones are the same in many functions. */
export const RUN = 4;

/** The address in an instruction. A number is only one when the image never moves. */
function targetOf({ memory }: OpenImage, { flow, memory: used, operation, access }: Instruction): Address | null {
  if ("to" in flow && flow.to !== null) return flow.to;
  if (used !== null) return used;
  if (!memory.fixedAddress) return null;
  const number = operation.kind === "address" ? operation.of.displacement : access?.displacement ?? null;
  return number !== null && number > 0n && memory.mappingOf(number as Address) ? (number as Address) : null;
}

/**
 * A variable of the thread at a fixed place, as in `fs:[0xffffffffffffe548]`, is before the start of the thread. The linker moves it, as
 * other data. That number is in the last part of the memory, where no program has anything, so it is good as its address.
 */
function threadVariableIn({ code }: OpenImage, { offset, size }: Instruction): Address | null {
  if (!code.bytes(offset, Math.min(size, 2)).includes(THREAD_PREFIX)) return null;
  const [, place] = /\bfs:\[(0xffffffff[89a-f][0-9a-f]{7})\]/.exec(code.text(offset).operands) ?? [];
  return place === undefined ? null : address(BigInt(place));
}

/** The byte before an instruction that uses fs. */
const THREAD_PREFIX = 0x64;

/** A short jump becomes a long one when the code between grows, and it is still the same. The distance stays in the short form, and nobody reads it. */
function withLongOpcode(bytes: Uint8Array): Uint8Array {
  if (bytes[0] === 0xeb) return Uint8Array.of(0xe9, ...bytes.subarray(1));
  return (bytes[0]! & 0xf0) === 0x70 ? Uint8Array.of(0x0f, bytes[0]! + 0x10, ...bytes.subarray(1)) : bytes;
}

/** The bytes of an instruction that say where the target is: 4 or 1 for a distance from its end, and 4 or 8 for an address. */
function fieldOf(end: Address, bytes: Uint8Array, target: Address): [from: number, to: number] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const distance = target - end;
  for (let i = bytes.length - 4; i > 0; i--) if (BigInt(view.getInt32(i, true)) === distance || BigInt(view.getUint32(i, true)) === target || BigInt.asUintN(64, BigInt(view.getInt32(i, true))) === target) return [i, i + 4];
  if (bytes.length > 8 && view.getBigUint64(bytes.length - 8, true) === target) return [bytes.length - 8, bytes.length];
  return [bytes.length <= 3 ? bytes.length - 1 : 1, bytes.length]; // a short jump
}

/** What stays the same when the target moves: the name of an import, and the text of a string. "": nothing. */
export function contentOf(open: OpenImage, at: Address): string {
  const imported = importedAt(open, at);
  // Many libraries can have a number 7. A name is enough, because Windows moves functions to other libraries between versions.
  if (imported) return `import ${imported.from.kind === "library" && imported.name.startsWith("#") ? `${imported.from.library} ` : ""}${imported.name}`;
  const text = open.code.isData(at) ? readString(open, at, 4) : null;
  return text === null ? "" : `text ${textWithoutBuild(text)}`;
}

function importedAt(open: OpenImage, at: Address) {
  const real = open.functions.realStart(at);
  return open.functions.importInSlot(real) ?? open.functions.importAt(real);
}

function textHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = mix(hash, text.charCodeAt(i));
  return hash;
}
