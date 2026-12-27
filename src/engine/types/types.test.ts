import { expect, test } from "bun:test";
import { join } from "node:path";
import { type DebugInfo, type DebugType, loadImage, readDebugInfo, type TypeId, type TypeTable } from "../../loaders/index.ts";
import { address } from "../../shared/index.ts";
import { findTypes } from "./findTypes.ts";
import { signatureText, typeText } from "./typeText.ts";

// Built from types.c. The expected values come from llvm-dwarfdump.
const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf/types.so")).bytes();

async function read(bytes: Uint8Array): Promise<DebugInfo> {
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return readDebugInfo(loaded.image, bytes);
}

const debug = await read(bytes);
const { types } = debug;
const only = (name: string): DebugType => {
  const [type, ...others] = findTypes(types, name);
  expect(others).toEqual([]);
  return type!;
};

test("a record has the place and the type of each member", () => {
  const item = only("item");
  if (item.kind !== "struct") throw new Error(item.kind);
  expect(item.size).toBe(64n);
  expect(item.members.map(({ offset, bits, type, name }) => [Number(offset), bits, typeText(types, type, name ?? "")])).toEqual([
    [0x00, null, "const char *name"],
    [0x08, null, "item *next"],
    [0x10, null, "(unnamed union) value"],
    [0x14, { first: 0, count: 1 }, "unsigned int ready"],
    [0x14, { first: 1, count: 3 }, "unsigned int kind"],
    [0x18, null, "level level"],
    [0x20, null, "limit limit"],
    [0x28, null, "short sizes[2][3]"],
    [0x38, null, "int (*compare)(const item *, const void *, ...)"],
  ]);
});

test("the values of an enum have a sign only when its type has one", () => {
  expect(only("level")).toMatchObject({ size: 4n, values: [{ name: "LOW", value: -1n }, { name: "HIGH", value: 7n }] });
  expect(only("limit")).toMatchObject({ size: 8n, values: [{ name: "NOTHING", value: 0n }, { name: "UNLIMITED", value: 2n ** 64n - 1n }] });
});

test("a type that is only announced has no size", () => {
  expect(only("hidden")).toEqual({ kind: "struct", name: "hidden", size: null, members: [], declared: null });
});

// Built from results.s.
test("the results of a function of Go are not parameters, also when the function is inlined", async () => {
  const { functions, types } = await read(await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf/results.so")).bytes());
  expect(functions.map((entry) => signatureText(types, entry)).sort()).toEqual(["(float64, int) scale(float64 x, int n)", "(int, bool) split(int n)", "(string, bool) name()", "int answer()", "int next(int n)", "int numbers(int last)[1000]", "void update(integer n)"]);
  expect(functions.find(({ name }) => name === "split")!.results.map(({ name }) => name)).toEqual(["half", "odd"]);
});

test("the variables of a function have their type, and where they are", () => {
  const count = debug.functions[0]!;
  expect(signatureText(types, count)).toBe("int count(item_t *first, hidden *unused, const int limit, ...)");
  const at = (start: bigint, end: bigint) => ({ start: address(start), end: address(end) });
  expect(count.parameters.map(({ places }) => places)).toEqual([
    [{ range: at(0x1390n, 0x13cdn), place: { kind: "register", register: "rdi" } }, { range: at(0x13cdn, 0x13e1n), place: { kind: "entryValue", register: "rdi" } }],
    [{ range: at(0x1390n, 0x13d2n), place: { kind: "register", register: "rsi" } }, { range: at(0x13d2n, 0x13e1n), place: { kind: "entryValue", register: "rsi" } }],
    [
      { range: at(0x1390n, 0x13d2n), place: { kind: "register", register: "rdx" } },
      { range: at(0x13d2n, 0x13dfn), place: { kind: "register", register: "rbx" } },
      { range: at(0x13dfn, 0x13e1n), place: { kind: "entryValue", register: "rdx" } },
    ],
  ]);
  expect(count.locals).toMatchObject([
    { name: "calls", places: [{ range: null, place: { kind: "address", address: 0x353cn } }] },
    { name: "copy", places: [{ range: null, place: { kind: "memory", register: "rbp", offset: -80n } }] },
  ]);
  expect(debug.globals).toMatchObject([{ name: "total", places: [{ place: { kind: "address", address: 0x3538n } }] }]);
});

test("the text of a type that is made of itself ends", () => {
  const itself = 0 as TypeId;
  const types: TypeTable = { ids: [itself], get: () => ({ kind: "function", returns: null, parameters: [itself, itself], variadic: false }) };
  expect(typeText(types, itself)).toContain("...");
});

test("damaged types never throw or hang", async () => {
  let seed = 1;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  const section = loaded.image.debugSections.find(({ name }) => name === ".debug_info")!;
  for (let run = 0; run < 1000; run++) {
    const damaged = bytes.slice();
    for (let i = 0; i < 3; i++) damaged[Number(section.offset) + random(Number(section.size))] = random(256);
    const { functions, types } = await read(damaged);
    for (const entry of functions) signatureText(types, entry);
    for (const id of types.ids) typeText(types, id);
    findTypes(types);
  }
}, 180_000); // it takes 2 seconds, and more when other tests run
