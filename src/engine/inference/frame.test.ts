import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { analyzeImage, type OpenImage } from "../openImage.ts";
import { readLibc } from "../signatures/libc.ts";
import { describeValues } from "./describeValues.ts";

// Built from frame.c.
const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf/frame.so")).bytes();
const loaded = loadImage(bytes);
if (loaded.kind !== "loaded") throw new Error(loaded.reason);
const debug = await readDebugInfo(loaded.image, bytes);
const decoder = await openDecoder();
const libc = await readLibc();
const withDebug = analyzeImage(decoder, loaded.image, debug, bytes, { libraryTypes: libc });
const stripped = analyzeImage(decoder, loaded.image, { ...debug, functions: [], globals: [] }, bytes, { libraryTypes: libc });

function valuesOf(open: OpenImage, name: string) {
  const entry = open.functions.at(withDebug.names.find(name)[0]!)!;
  if (entry.kind !== "code") throw new Error(`${name} has no code`);
  return describeValues(open, entry);
}

const frameOf = (open: OpenImage, name: string) => valuesOf(open, name).frame!.map(({ offset, name, type, size, room }) => `${offset} ${name}: ${type}, ${size} of ${room}`);
const meaningsOf = (open: OpenImage, name: string) =>
  [...valuesOf(open, name).meanings].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, { operand, argument }]) => (argument === null ? operand! : `${argument} = ${operand ?? "?"}`));

test("the frame has the places that the code uses, with a name also without debug information", () => {
  // The code does not use `rbp`, and clang then counts the variables from where `rsp` is after the start.
  expect(frameOf(withDebug, "locals")).toMatchInlineSnapshot(`
    [
      "-88 pair: pair, 16 of 16",
      "-72 buffer: char[40], 40 of 40",
      "-32 saved_rbx: null, 8 of 8",
      "-24 saved_r14: null, 8 of 8",
      "-16 saved_r15: null, 8 of 8",
      "-8 saved_rbp: null, 8 of 8",
      "0 return_address: null, 8 of null",
    ]
  `);
  // Nothing says the size of the buffer, but the next place starts 40 bytes after it.
  expect(frameOf(stripped, "locals")).toMatchInlineSnapshot(`
    [
      "-88 var_58: null, 8 of 16",
      "-72 var_48: null, null of 40",
      "-32 saved_rbx: null, 8 of 8",
      "-24 saved_r14: null, 8 of 8",
      "-16 saved_r15: null, 8 of 8",
      "-8 saved_rbp: null, 8 of 8",
      "0 return_address: null, 8 of null",
    ]
  `);
});

test("the arguments after the sixth are on the stack", () => {
  expect(meaningsOf(withDebug, "many")).toMatchInlineSnapshot(`
    [
      "g",
      "h",
      "h->first",
    ]
  `);
  expect(meaningsOf(stripped, "many")).toMatchInlineSnapshot(`
    [
      "arg_8",
      "arg_10",
    ]
  `);
  // `getnameinfo` takes its flags there.
  expect(meaningsOf(stripped, "name_of")).toMatchInlineSnapshot(`
    [
      "flags = var_8",
      "hostlen = ?",
      "serv = ?",
      "servlen = ?",
    ]
  `);
});
