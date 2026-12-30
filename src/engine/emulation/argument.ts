import { readFileSync } from "node:fs";
import type { Address } from "../../shared/index.ts";
import type { Names } from "../names.ts";
import { integerBytes } from "../run/integers.ts";

/** What the user gives to an emulated function. */
export type Argument =
  | { kind: "integer"; value: bigint }
  | { kind: "float"; value: number }
  /** The function gets the address of these bytes. `parts`: what the emulator writes in them, because it has an address that nobody knows yet. */
  | { kind: "memory"; bytes: Uint8Array; parts?: readonly { offset: number; argument: Argument }[] }
  /** The function gets the address of something in the image. */
  | { kind: "address"; at: Address };

/** What the user gives to a function that a fuzzer runs. */
export type FuzzArgument =
  | Argument
  /** The function gets the address of the bytes that change. `isText`: a zero goes after them. */
  | { kind: "input"; isText: boolean }
  /** How many of these bytes there are. */
  | { kind: "size" };

const MAX_ZEROS = 2 ** 30;

/** Separates arguments as the user types them: `5 "hello world" zeros:64 {u32:5 text:hi}`. Text in quotes is `text:`. */
export function splitArguments(text: string): string[] {
  const parts: string[] = [];
  let [part, depth, isQuoted] = ["", 0, false];
  for (const letter of `${text} `) {
    if (letter === '"') isQuoted = !isQuoted;
    if (!isQuoted) depth += letter === "{" ? 1 : letter === "}" ? -1 : 0;
    if (isQuoted || depth > 0 || !/\s/.test(letter)) part += letter;
    else if (part !== "") [parts[parts.length], part] = [part, ""];
  }
  if (part.trim() !== "") parts.push(part.trimEnd()); // without its last quote or brace
  return parts.map((each) => (each.startsWith("{") ? each : `${each.startsWith('"') ? "text:" : ""}${each.replaceAll('"', "")}`));
}

/** Reads `42`, `-1`, `0x10`, `1.5`, `text:hello`, `wide:hello` for a text of UTF-16, `bytes:00ff`, `zeros:64`, `file:in.bin`, `textfile:in.txt`, `{u32:5 text:hello}` or the name of something in the image. */
export function parseArgument(text: string, names: Names): Argument | { problem: string } {
  if (/^-?(\d+|0x[0-9a-f]+)$/i.test(text)) return { kind: "integer", value: text.startsWith("-") ? -BigInt(text.slice(1)) : BigInt(text) };
  if (/^-?\d+\.\d+(e[+-]?\d+)?$/i.test(text)) return { kind: "float", value: Number(text) };
  if (text.startsWith("{")) return parseStruct(text, names);
  const [, how, rest] = /^(text|wide|bytes|zeros|file|textfile):(.*)$/s.exec(text) ?? [];
  if (how === "text") return { kind: "memory", bytes: new TextEncoder().encode(`${rest}\0`) };
  if (how === "wide") return { kind: "memory", bytes: Uint8Array.from(Buffer.from(`${rest}\0`, "utf16le")) };
  if (how === "bytes" && /^([0-9a-f]{2})+$/i.test(rest!)) return { kind: "memory", bytes: Uint8Array.fromHex(rest!) };
  if (how === "zeros" && /^\d+$/.test(rest!) && Number(rest) > 0 && Number(rest) <= MAX_ZEROS) return { kind: "memory", bytes: new Uint8Array(Number(rest)) };
  if (how === "file" || how === "textfile") return readArgument(rest!, how === "textfile");
  const found = how === undefined ? names.find(text) : [];
  if (found.length === 1) return { kind: "address", at: found[0]! };
  if (text.startsWith("--")) return { problem: `${text} is an option, so it goes before the --` };
  return { problem: `${text} is not an argument. It can be 42, 1.5, text:hello, wide:hello, bytes:00ff, zeros:64, file:in.bin, '{u32:5 text:hello}' or a name in the file` };
}

const POINTER = 8;
const MAX_SKIP = 2 ** 20;

/** Reads the members of a struct, each one where C would put it: `u8:1`, `u16:1`, `u32:1` and `u64:1`, `skip:12` for 12 bytes of zeros, and any argument, which has 8 bytes: a number, or the address of its bytes. */
function parseStruct(text: string, names: Names): Argument | { problem: string } {
  if (!text.endsWith("}")) return { problem: `${text} has no } at its end` };
  const bytes: number[] = [];
  const parts: { offset: number; argument: Argument }[] = [];
  const align = (size: number) => { while (bytes.length % size !== 0) bytes.push(0); };
  let widest = 1;
  for (const member of splitArguments(text.slice(1, -1))) {
    const [, how, value] = /^(u8|u16|u32|u64|skip):(-?\d+|0x[0-9a-f]+)$/i.exec(member) ?? [];
    if (how === "skip") {
      if (Number(value) < 0 || Number(value) > MAX_SKIP) return { problem: `${member} is not a size` };
      for (let i = 0; i < Number(value); i++) bytes.push(0);
      continue;
    }
    const argument = parseArgument(how === undefined ? member : value!, names);
    if ("problem" in argument) return argument;
    const size = how === undefined ? POINTER : Number(how.slice(1)) / 8;
    widest = Math.max(widest, size);
    align(size);
    if (argument.kind === "integer") {
      if (argument.value >= 1n << BigInt(size * 8) || argument.value < -(1n << BigInt(size * 8 - 1))) return { problem: `${member} does not fit in ${size} bytes` };
      bytes.push(...integerBytes(argument.value).subarray(0, size));
    } else if (argument.kind === "float") bytes.push(...new Uint8Array(new Float64Array([argument.value]).buffer));
    else {
      parts.push({ offset: bytes.length, argument });
      for (let i = 0; i < POINTER; i++) bytes.push(0);
    }
  }
  align(widest);
  return bytes.length === 0 ? { problem: `${text} has nothing in it` } : { kind: "memory", bytes: Uint8Array.from(bytes), parts };
}

/** `isText`: a zero goes after the bytes, as in a string of C. */
function readArgument(path: string, isText: boolean): Argument | { problem: string } {
  try {
    const bytes = readFileSync(path);
    return { kind: "memory", bytes: isText ? withZero(bytes) : Uint8Array.from(bytes) };
  } catch {
    return { problem: `gander cannot read the file ${path}` };
  }
}

/** Reads also `input`, `text` and `size`: the bytes that a fuzzer changes, the same with a zero after them, and how many there are. */
export function parseFuzzArgument(text: string, names: Names): FuzzArgument | { problem: string } {
  if (text === "input" || text === "text") return { kind: "input", isText: text === "text" };
  return text === "size" ? { kind: "size" } : parseArgument(text, names);
}

/** As a string of C. */
export function withZero(bytes: Uint8Array): Uint8Array {
  const text = new Uint8Array(bytes.length + 1);
  text.set(bytes);
  return text;
}
