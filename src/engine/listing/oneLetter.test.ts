import { expect, test } from "bun:test";
import type { Image } from "../../loaders/index.ts";
import { address, fileOffset } from "../../shared/index.ts";
import { Memory } from "../memory.ts";
import type { OpenImage } from "../openImage.ts";
import { readString } from "./reference.ts";

const START = 0x1000n;

function read(data: string, at: number, { write = false, minimum = undefined as number | undefined } = {}) {
  const bytes = new Uint8Array(Buffer.from(data));
  const size = BigInt(bytes.length);
  const image = { mappings: [{ address: address(START), size, source: { offset: fileOffset(0n), size }, permissions: { read: true, write, execute: false } }], pointers: [], imports: [], choices: [], variableSlots: [], sealed: [], coverage: [] } as unknown as Image;
  return readString({ image, memory: new Memory(image, bytes) } as unknown as OpenImage, address(START + BigInt(at)), minimum);
}

test("one letter next to other texts is a text", () => {
  expect(read("=%#\0r\0\\\0w\0=\0%s\0", 6)).toBe("\\");
  expect(read("abc\0\n\0def\0", 4)).toBe("\n");
  expect(read("ab\0r\0\0\0\0", 3)).toBe("r"); // the last one
  expect(read("%s\0def\0", 1)).toBe("s"); // the end of another one
});

test("a number, and a text with two bytes for each letter, are not one letter", () => {
  expect(read("abc\0A\0\0\0B\0\0\0", 4)).toBeNull();
  expect(read("abc\0h\0e\0l\0l\0o\0\0\0", 4)).toBeNull();
  expect(read("abcd\0\0\0\0a\0\0\0", 8)).toBeNull();
});

test("a variable of the program with one letter is not text, and neither is it for who wants more letters", () => {
  expect(read("abc\0L\0def\0", 4, { write: true })).toBeNull();
  expect(read("abc\0L\0def\0", 4, { minimum: 2 })).toBeNull();
});
