import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { address } from "../../shared/index.ts";
import { describeAddress, referenceText } from "../listing/reference.ts";
import { analyzeImage, openImage } from "../openImage.ts";
import { search } from "../search/search.ts";

async function read(file: string) {
  const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf", file)).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return [await openDecoder(), loaded.image, await readDebugInfo(loaded.image, bytes), bytes] as const;
}

// One has its pointers in a table of the file, and the other never moves, so they are plain numbers.
for (const file of ["classes.so", "classes"]) test(`the classes of ${file} are there without symbols`, async () => {
  const open = analyzeImage(...await read(file));
  const { classes, names } = open;
  const shown = classes.all.map(({ name, bases, virtual }) => ({ name, bases, virtual: virtual.map((at) => at && names.ofFunction(at)) }));
  expect(shown.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
    { name: "Label", bases: ["Square", "Named"], virtual: ["Label::virtual_0", "Label::virtual_1", "Label::virtual_2", "Square::virtual_3", "Label::virtual_4"] },
    { name: "Named", bases: [], virtual: [] }, // no object is only this, so the compiler left out its table
    { name: "Problem", bases: ["std::runtime_error"], virtual: ["Problem::virtual_0", "Problem::virtual_1", "Problem::virtual_2"] },
    { name: "Shape", bases: [], virtual: [] },
    { name: "Square", bases: ["Shape"], virtual: ["Square::virtual_0", "Square::virtual_1", "Square::virtual_2", "Square::virtual_3"] },
  ]);
  const { table, virtual: [first] } = classes.all.find(({ name }) => name === "Square")!;
  expect(names.find("vtable for Square")).toEqual([table!]);
  expect(names.find("Square::virtual_0")).toEqual([first!]);
  expect(search(open, "Label::virtual", 9).hits).toHaveLength(4);
  // The code that makes an object writes the address after the header of the table.
  expect(referenceText(describeAddress(open, address(table! + 16n)))).toBe("vtable for Square");
});

test("a table ends where its symbol says, or where something refers to the next thing", async () => {
  const [decoder, image, debug, bytes] = await read("classes.so");
  const square = (changed: typeof image) => analyzeImage(decoder, changed, debug, bytes).classes.all.find(({ name }) => name === "Square")!;
  const { table, virtual } = square(image);
  const symbol = { name: "_ZTV6Square", sourceName: "vtable for Square", address: table!, size: 32n, kind: "data", binding: "weak", isHidden: false, table: "static", version: null } as const;
  expect(square({ ...image, symbols: [symbol] }).virtual).toEqual(virtual.slice(0, 2));
  const pointer = { ...image.pointers[0]!, to: address(table! + 40n) };
  expect(square({ ...image, pointers: [...image.pointers, pointer] }).virtual).toEqual(virtual.slice(0, 3));
});

test("there are no classes until gander found the functions", async () => {
  const open = openImage(...await read("classes.so"));
  expect(open.classes.all).toEqual([]);
  for (const _ of open.functions.discover());
  expect(open.classes.all).toHaveLength(5);
});

test("a table has its class also where another thing ends, and the variables for exceptions are not a table", async () => {
  const [decoder, image, debug, bytes] = await read("pointer-text");
  const table = address(0x612130n);
  const symbol = { name: "__fini_array_end", sourceName: "__fini_array_end", address: table, size: 0n, kind: "unknown", binding: "global", isHidden: false, table: "static", version: null } as const;
  const open = analyzeImage(decoder, { ...image, symbols: [symbol] }, debug, bytes);
  expect(open.names.at(table)).toBe("__fini_array_end");
  expect(referenceText(describeAddress(open, address(table + 16n)))).toBe("vtable for Shape");
  expect(open.classes.all.map(({ name, table }) => ({ name, table }))).toEqual([{ name: "Shape", table }]);
});

test("the tables can be in the same segment as the code, as old linkers put them", async () => {
  const open = analyzeImage(...await read("old-layout"));
  const { classes, names, functions, pointers, memory } = open;
  expect(classes.all.map(({ name, bases, virtual }) => ({ name, bases, virtual: virtual.map((at) => at && names.ofFunction(at)) }))).toEqual([
    { name: "Shape", bases: [], virtual: ["Shape::virtual_0", "Shape::virtual_1"] },
    { name: "Square", bases: ["Shape"], virtual: ["Square::virtual_0", "Shape::virtual_1"] },
  ]);
  // Only a table has the address of the stub, and the unwind information describes all the stubs as one function.
  const stub = [...functions].find(({ kind, address }) => kind === "stub" && names.ofFunction(address) === "abs")!;
  const offset = memory.offsetOf(stub.address)!;
  expect(Array.from(pointers.to(offset, offset + 1), ({ at }) => at)).toEqual([address(0x4008a8n)]);
});
