import { type Address, address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";
import { afterPrologue } from "./afterPrologue.ts";
import { type FileNames, parseNumber } from "./expression.ts";
import { type StopPoint, StopPoints } from "./stopPoints.ts";
import { systemCallNumber } from "./systemCalls.ts";

const MAX_SIZE = 4096;

/** Reads the texts of `--at`: `parse`, `parse+0x45`, `libc:malloc`, `syscall:connect`, `write:counter` or `bad-write`. `path`: the one of the open file. */
export function readStopPoints(open: OpenImage, path: string, texts: readonly string[], names: FileNames): StopPoints | { problem: string } {
  const all: StopPoint[] = [];
  for (const text of texts) {
    const point = readOne(open, path, text, names);
    if ("problem" in point) return point;
    all.push(point);
  }
  return new StopPoints(all);
}

function readOne(open: OpenImage, path: string, text: string, names: FileNames): StopPoint | { problem: string } {
  if (text === "bad-write" || text === "bad-read") return { kind: "badUse", text, how: text === "bad-write" ? "write" : "read" };
  if (text.startsWith("write:")) return readWrite(path, text, names);
  const [, call] = /^syscall:(.+)$/.exec(text) ?? [];
  if (call === undefined) return readPlace(open, path, text, names);
  const number = systemCallNumber(call);
  return number === null ? { problem: `Linux has no system call ${call}` } : { kind: "call", text, number };
}

function readPlace(open: OpenImage, path: string, text: string, names: FileNames): StopPoint | { problem: string } {
  const { functions, image } = open;
  const place = (addresses: readonly Address[], isInLibrary = false): StopPoint => ({ kind: "place", text, at: addresses.map((address) => ({ path, address, others: [] })), isInLibrary });
  const isExact = /^0x|^\d+$|[+-](0x[0-9a-f]+|\d+)$/i.test(text); // such as `main+0x12`
  if (isExact ? isOutside(open, text) : open.names.find(text).length === 0) return place([], true); // the process knows which libraries there are
  const found = names.find(text);
  if (typeof found === "object") return found;
  if (isExact) return place([found]); // an address means exactly that instruction
  if (functions.startOf(found) === null) return place([], true); // only the place of its address, which is not code
  if (!image.choices.some(({ resolver }) => resolver === found)) return place([afterPrologue(open, found)], functions.importAt(found) !== null);
  // The code of `memcpy` in a static program only runs once, to choose the best one for the processor. The calls go through a stub.
  const stubs = functions.stubsOf(found);
  return place(stubs.length > 0 ? stubs : [found]);
}

/** `parse+0x45` is in the library when `parse` is an import, and not at a stub after the one of `parse`. So is a place after the name of a library, such as `libz.so.1:0x5100`. */
function isOutside({ names, functions }: OpenImage, text: string): boolean {
  const [, start, distance] = /^(.+)\+(0x[0-9a-f]+|\d+)$/i.exec(text) ?? [];
  for (const at of start === undefined ? [] : names.find(start)) {
    if (functions.importInSlot(at)) return true; // only the place of its address is here
    const entry = functions.at(at);
    if (entry?.kind === "stub" && entry.to.kind === "import") return BigInt(distance!) >= BigInt(entry.size);
  }
  return /^[^:]+:[^:]/.test(text) && names.find(text).length === 0;
}

/** Reads `write:counter`, `write:main_table+0x10:8` or `write:0x7f3a10:4`. An address that is not in the file is one of the process, such as one of the heap. */
function readWrite(path: string, text: string, names: FileNames): StopPoint | { problem: string } {
  const [, place = "", sizeText] = /^write:(.+?)(?::(0x[0-9a-f]+|\d+))?$/i.exec(text) ?? [];
  if (place === "") return { problem: `${text} has no place. It can be write:counter, write:0x4c5010:8 or write:table+0x10:4` };
  const found = findWritten(place, names);
  if ("problem" in found) return found;
  const { at, isInFile } = found;
  const size = sizeText !== undefined ? Number(sizeText) : isInFile ? names.sizeAt(at) : null;
  if (size === null) return { problem: `gander does not know how many bytes ${place} has. Say it, as in write:${place}:8` };
  if (size < 1 || size > MAX_SIZE) return { problem: `${text} has to be from 1 to ${MAX_SIZE} bytes` };
  return { kind: "write", text: place, at: isInFile ? { path, address: at } : at, size };
}

/** As `--read`, it takes `table+8*4`. A number that is not in the file, also with a sum, is an address of the process. */
function findWritten(place: string, names: FileNames): { at: Address; isInFile: boolean } | { problem: string } {
  const found = names.find(place);
  if (typeof found !== "object") return { at: found, isInFile: true };
  const number = parseNumber(place, names);
  if ("problem" in number || number.constant === null || number.constant < 0n) return found;
  const at = address(number.constant);
  const isInFile = names.has(at);
  return isInFile || !number.isName ? { at, isInFile } : found;
}
