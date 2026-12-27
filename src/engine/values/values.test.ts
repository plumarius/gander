import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { loadImage, readDebugInfo, type TypeId } from "../../loaders/index.ts";
import { address } from "../../shared/index.ts";
import { analyzeImage, openImage } from "../openImage.ts";
import { locate } from "../session/place.ts";
import { FileValues } from "./fileValues.ts";
import { insideVariable } from "./insideVariable.ts";
import { ValueLines } from "./valueLines.ts";

// Built from values.c, which has the expected values.
const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf/values.so")).bytes();
const decoder = await openDecoder();

async function open(bytes: Uint8Array, start = analyzeImage) {
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return start(decoder, loaded.image, await readDebugInfo(loaded.image, bytes), bytes);
}

const image = await open(bytes);
const variable = (name: string) => image.variables.at(image.names.find(name)[0]!)!;
function linesOf(name: string, opened: string[] = [], columns = Infinity) {
  const lines = new ValueLines(new FileValues(image), variable(name), opened, columns);
  return lines.between(0, lines.total).map(({ depth, text }) => "  ".repeat(depth) + text.map(({ text }) => text).join(""));
}

test("a record is an initializer without the parts that are zero", () => {
  const lines = linesOf("table");
  expect(lines).toHaveLength(16);
  expect(lines[0]).toBe("[0] = {}");
  // The pointers are zeros in the file.
  expect(lines[1]).toBe('[1] = { .run = twice, .name = "twice", .size = 0x28, .mode = WRITE, .value = { .number = 1036831949 } }');
  expect(lines[2]).toBe('[2] = { .run = import missing, .name = "x", .mode = ANY, .pair = { [1] = -7 }, .kind = 5, .bias = -3 }');
  expect(lines[13]).toBe("[13] = { .mode = 9, .pair = { 1, 2 }, .value = { .number = 3 } }");
});

test("an open part shows everything, also what is zero", () => {
  expect(linesOf("table", ["1", "1.7"]).slice(1, 15)).toEqual([
    "[1] = {", "  .run = twice", '  .name = "twice"', "  .size = 0x28", "  .mode = WRITE", "  .pair = {}", "  .ready = 0", "  .kind = 0", "  .bias = 0",
    "  .value = { .number = 1036831949 }", "}", '[2] = { .run = import missing, .name = "x", .mode = ANY, .pair = { [1] = -7 }, .kind = 5, .bias = -3 }', "[3] = {}", "[4] = {}",
  ]);
  expect(linesOf("table", ["1.8"])).toHaveLength(16); // inside a part that is closed
  expect(linesOf("table", ["1", "1.8"]).slice(10, 14)).toEqual(["  .value = {", "    .number = 1036831949", "    .ratio = 0.1", "  }"]);
});

test("any part of the lines is the same as in the whole text", () => {
  const lines = new ValueLines(new FileValues(image), variable("table"), ["0", "2", "2.4", "13", "13.8", "14"], Infinity);
  const all = lines.between(0, lines.total);
  expect(all.map(({ line }) => line)).toEqual(Array.from({ length: lines.total }, (_, i) => i));
  for (let first = 0; first < lines.total; first++) {
    for (const count of [1, 5]) expect(lines.between(first, first + count)).toEqual(all.slice(first, first + count));
  }
});

test("simple values are written as their type says", () => {
  expect(linesOf("words")).toEqual(['"one\\0two"']);
  expect(linesOf("codes")).toEqual(["[0] = 'a'", "[1] = '\\''", "[2] = 1", "[3] = 0xff"]);
  expect(linesOf("half")).toEqual(["0.5"]);
  expect(linesOf("enabled")).toEqual(["true"]);
  expect(linesOf("count.calls")).toEqual(["5"]); // inside a function
  expect(linesOf("untouched").slice(998)).toEqual(["[998] = 0", "[999] = 0"]);
});

test("a pointer with a length is its text, when it is text", () => {
  const [text, other] = linesOf("sized");
  expect(text).toBe('[0] = "hello"');
  expect(other).toMatch(/^\[1\] = \{ \.start = 0x\w+, \.count = 1 \}$/);
  expect(linesOf("sized", ["0"]).slice(0, 4)).toEqual(["[0] = {", '  .start = "hello, world"', "  .count = 5", "}"]);
});

test("a variable that the linker removed is left out", () => {
  expect(image.debug.globals.map(({ name }) => name)).toContain("table");
  expect(image.debug.globals.map(({ name }) => name)).not.toContain("removed");
});

test("a line that is too long says how many parts are missing", () => {
  expect(linesOf("table", [], 50)[2]).toBe('[2] = { .run = import missing, .name = "x" /* +4 */ }');
  expect(linesOf("table", [], 0)[13]).toBe("[13] = { .mode = 9 /* +2 */ }");
});

test("an address inside a variable goes to the line that has it", () => {
  const { address: table } = variable("table");
  for (const [offset, line] of [[0n, 0], [13n * 40n, 13], [13n * 40n + 39n, 13]] as const) {
    expect(locate(image, address(table + offset))).toEqual({ kind: "value", variable: table, at: address(table + offset), opened: [], line });
  }
  const { address: single } = variable("single");
  for (const [offset, line] of [[16n, 2], [20n, 2], [26n, 3], [36n, 8]] as const) expect(locate(image, address(single + offset))).toMatchObject({ kind: "value", line });
  expect(locate(image, address(table + 16n * 40n))).toMatchObject({ kind: "value", variable: variable("chosen").address });
});

test("damaged types never throw or hang", async () => {
  let seed = 1;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  const section = (await loadedSections())[".debug_info"]!;
  for (let run = 0; run < 500; run++) {
    const damaged = bytes.slice();
    for (let i = 0; i < 3; i++) damaged[section.offset + random(section.size)] = random(256);
    const opened = await open(damaged, openImage);
    for (const { places: [first] } of opened.debug.globals) {
      const found = first?.place.kind === "address" ? opened.variables.at(first.place.address) : null;
      if (found) new ValueLines(new FileValues(opened), found, ["0", "1", "1.0"], 100).between(0, 50);
    }
  }
}, 180_000); // it takes 2 seconds, and more when other tests run

async function loadedSections() {
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return Object.fromEntries(loaded.image.debugSections.map(({ name, offset, size }) => [name, { offset: Number(offset), size: Number(size) }]));
}

test("a type that is inside itself ends", () => {
  const itself = 0 as TypeId;
  const types = {
    ids: [itself],
    get: () => ({ kind: "struct" as const, name: null, size: 8n, declared: null, members: [0, 1].map(() => ({ kind: "member" as const, name: "it", type: itself, offset: 0n, bits: null })) }),
  };
  const damaged = { ...image, debug: { ...image.debug, types } };
  const lines = new ValueLines(new FileValues(damaged), { address: variable("half").address, size: 8, name: null, type: itself }, [], 100);
  expect(lines.between(0, 2)).toHaveLength(2);
});

test("a place inside of a variable has the name of the part that starts there", () => {
  const at = (name: string, offset: number) => insideVariable(image, address(image.names.find(name)[0]! + BigInt(offset)));
  const size = variable("table").size / 16;
  expect(at("table", 13 * size)).toBe("table[13]");
  expect([8, 28, 30].map((offset) => at("table", size + offset))).toEqual(["table[1].name", "table[1].pair", "table[1].pair[1]"]);
  expect(at("table", size + 9)).toBe("table[1].name+0x1");
  expect(at("table", size + 32)).toBe("table[1]+0x20"); // `ready`, which shares its byte
  expect(at("table", size + 37)).toBe("table[1].value+0x1"); // a union
  expect(at("numbers", 16)).toBe("numbers[4]");
  expect(at("table", 0)).toBeNull();
});
