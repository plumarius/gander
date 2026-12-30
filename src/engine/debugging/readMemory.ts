import type { Decoder } from "../../decoder/index.ts";
import { type Address, address, hex } from "../../shared/index.ts";
import { decodeFrom, sizeOfCode } from "../code/decodeFrom.ts";
import type { LiveMemory } from "../run/liveMemory.ts";
import type { ProcessPlaces } from "../run/processPlaces.ts";
import { evaluateNumber, type Moment } from "./evaluate.ts";
import { type FileNames, parseNumber, placeOf } from "./expression.ts";
import type { NumberOperation } from "./operations.ts";
import type { Process } from "./process.ts";

/** Memory that the user wants to see. `text`: such as `rsi`, `rsp+0x20`, `counter` or `u64[rdi+16]`. `size`: how many bytes, or how many instructions when it is code. `file`: where the user wants the bytes, and not on the screen. */
export interface MemoryQuestion { text: string; at: NumberOperation; size: NumberOperation; isCode: boolean; file: string | null }

/** How many bytes to read when neither the user nor the file says it. */
const READ_SIZE = 32;
/** For the screen, where each byte takes four letters. */
const MAX_READ = 4096;
/** It takes a second or two, which are part of the time that the user gives the program. */
const MAX_IN_FILE = 16 * 2 ** 20;
const PAGE = 4096;
const READ_EXAMPLES = "It can be rsi:32, rsi:rdx, rsp+0x20:8, counter, table+rax*8:8, u64[rdi+16]:32 or 0x7ffe10:8, or rip:20i for 20 instructions. rsi:0x10000=out.bin writes the bytes to a file";

const maxFor = (file: string | null) => (file === null ? MAX_READ : MAX_IN_FILE);

/** Reads `rsi`, `rsp+0x20:8`, `rsi:rdx`, `shop::total:8`, `u64[rdi+16]:32`, `rip:20i` or `rsi:0x10000=out.bin`. */
export function parseMemoryQuestion(question: string, names: FileNames): MemoryQuestion | { problem: string } {
  const [, memory = question, file = null] = /^([^=]+)=([^=].*)$/s.exec(question) ?? [];
  const [, text, sizeText] = /^(.*?[^:])(?::([^:]+))?$/s.exec(memory) ?? [];
  const [, count] = /^(\d+)i$/.exec(sizeText ?? "") ?? [];
  const wrong = (why: string) => ({ problem: `${question} is not something to read: ${why}. ${READ_EXAMPLES}` });
  const place = parseNumber(text ?? "", names);
  if ("problem" in place) return wrong(place.problem);
  if (place.isRead && (place.size !== 8 || place.hasSign)) return wrong(`${place.text} is a number and not an address. To see its bytes, use the address that is in the brackets`);
  if (count !== undefined && file !== null) return wrong("a file gets bytes and not instructions, so its size has no i");
  const known = place.constant === null || place.constant < 0n ? null : names.sizeAt(address(place.constant));
  const size = parseNumber(count ?? sizeText ?? `${known || READ_SIZE}`, names);
  if ("problem" in size) return wrong(size.problem);
  if (sizeText !== undefined && size.constant !== null && (size.constant < 1n || size.constant > maxFor(file))) return wrong(`the size has to be from 1 to ${maxFor(file)}${file === null ? ". More bytes can go to a file" : ""}`);
  return { text: text!, at: placeOf(place, names), size: size.operation, isCode: count !== undefined, file };
}

/** `read`: what the user asked for. Without `problem` it has `bytes`, or `code` when the question was about code. */
export interface MemoryAnswer {
  read: string;
  /** Where the user wants `bytes`. */
  file: string | null;
  address: Address | null;
  bytes: Uint8Array | null;
  /** How many bytes the user asked for, when these are fewer: gander does not read more, or the process does not have them. */
  cutFrom: bigint | null;
  code: { address: Address; instruction: string; note: string | null }[];
  problem: string | null;
}

/** The pages that the process has, when the last ones are not there, as after the end of the stack. */
async function readStart(target: Process["target"], at: Address, size: number): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [];
  for (let next = 0; next < size;) {
    const part = await target.read(address(at + BigInt(next)), Math.min(size - next, PAGE - Number((at + BigInt(next)) % BigInt(PAGE))));
    if (part === null) break;
    parts.push(part);
    next += part.length;
  }
  return parts.length === 0 ? null : new Uint8Array(Buffer.concat(parts));
}

export async function readMemory({ text, at: place, size: wanted, isCode, file }: MemoryQuestion, process: Process, live: LiveMemory, places: ProcessPlaces, decoder: Decoder): Promise<MemoryAnswer> {
  const moment: Moment = { registers: await process.registers(), read: (at, size) => process.target.read(at, size), toProcess: (at) => places.toRun(at), hit: process.wanted.hit };
  const [found, whole] = [await evaluateNumber(place, moment), await evaluateNumber(wanted, moment)];
  const nothing: MemoryAnswer = { read: text, file, address: null, bytes: null, cutFrom: null, code: [], problem: null };
  if (found === null || whole === null) return { ...nothing, problem: "the process does not have the memory that says where it is" };
  const at = address(BigInt.asUintN(64, found));
  if (whole <= 0n) return { ...nothing, address: at, problem: `the size is ${whole}` };
  const max = maxFor(file);
  const size = Number(whole > max ? max : whole);
  const missing = { ...nothing, address: at, problem: "the process does not have these bytes" };
  if (!isCode) {
    const bytes = await process.target.read(at, size) ?? await readStart(process.target, at, size);
    return bytes ? { ...nothing, address: at, bytes, cutFrom: whole > bytes.length ? whole : null } : missing;
  }
  const rows = decodeFrom(decoder, at, await live.settle(() => live.read(at, sizeOfCode(size))), size);
  if (rows.length === 0) return missing;
  return { ...nothing, address: at, code: rows.map(({ address, bytes, text, instruction: { flow, memory } }) => {
    const to = ("to" in flow ? flow.to : null) ?? memory;
    const name = to === null ? null : places.nameOf(to);
    return { address, instruction: text ?? `(${bytes.toHex()} is not code)`, note: name === null || name === hex(to!) ? null : name };
  }) };
}
