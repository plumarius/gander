import { expect, test } from "bun:test";
import { join } from "node:path";
import { hex } from "../../../shared/index.ts";
import { readDebugInfo } from "../../debug/index.ts";
import { findInFile } from "../../image/mapping.ts";
import { elfOf } from "../../image/image.ts";
import { loadImage } from "../../loadImage.ts";

// Built from object.c. `bun tools/corpus/main.ts check` links the same files with lld, and all the bytes must be the same.
async function load(name: string) {
  const file = await Bun.file(join(import.meta.dir, "../../../../tests/fixtures/corpus", name)).bytes();
  const loaded = loadImage(file);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  const { image, bytes } = loaded;
  const symbol = (name: string) => image.symbols.find((entry) => entry.name === name)!.address;
  const nameAt = (at: bigint) => image.symbols.find(({ address }) => address === at)?.name;
  const read = (at: bigint, size: number) => {
    const { offset } = findInFile(image.mappings, at as never)!;
    return bytes.subarray(Number(offset), Number(offset) + size);
  };
  return { file, image, bytes, symbol, nameAt, read };
}

test("the data has the address of each function", async () => {
  const { image, symbol, nameAt } = await load("object.o");
  const table = symbol("table");
  expect(image.pointers.filter(({ at }) => at >= table && at < table + 24n).map(({ at, to }) => [at - table, nameAt(to)])).toEqual([[0n, "first"], [8n, "second"]]);
  // The third one is in another file.
  expect(image.imports.find(({ name }) => name === "other_file")!.slots).toContain(table + 16n as never);
});

test("a call to another file goes to a stub, as in a program", async () => {
  const { image, read } = await load("object.o");
  const stubs = image.sections.find(({ name }) => name === "(stubs)")!;
  const slots = Array.from({ length: Number(stubs.size) / 8 }, (_, i) => {
    const at = stubs.address! + BigInt(i * 8);
    const code = read(at, 6);
    expect(code.subarray(0, 2).toHex()).toBe("ff25"); // jmp [rip + distance]
    return at + 6n + BigInt(new DataView(code.buffer, code.byteOffset).getInt32(2, true));
  });
  expect(slots.map((slot) => image.imports.find((entry) => (entry.slots as readonly bigint[]).includes(slot))?.name)).toEqual(["__tls_get_addr", "other_file"]);
});

test("a variable of another file has a place and a name", async () => {
  const { image, symbol } = await load("object-fixed.o");
  const room = image.sections.find(({ name }) => name === "(variables of other files)")!;
  expect(symbol("other_variable")).toBe(room.address!);
});

test("each section, also the ones without bytes, has a place of its own", async () => {
  const { image, symbol } = await load("object.o");
  const placed = image.sections.filter(({ address, size }) => address !== null && size > 0n).sort((a, b) => Number(a.address! - b.address!));
  for (const [i, { address, size }] of placed.entries()) expect(address! + size <= (placed[i + 1]?.address ?? 1n << 64n)).toBe(true);
  expect(image.mappings.some(({ address, size }) => symbol("common_variable") >= address && symbol("common_variable") < address + size)).toBe(true);
});

test("the debug information is of the addresses that gander gives, also when it is compressed", async () => {
  const { image, bytes, symbol, file } = await load("object.o");
  expect(image.debugSections.find(({ name }) => name === ".debug_info")!.compression).toBeNull();
  expect(image.sections.find(({ name }) => name === ".debug_info")!.offset! < file.length).toBe(true);
  const { functions, globals, diagnostics } = await readDebugInfo(image, bytes);
  expect(diagnostics).toEqual([]);
  expect(functions.map(({ name, ranges }) => [name, hex(ranges[0]!.start)]).sort()).toEqual(["first", "second", "use"].map((name) => [name, hex(symbol(name))]));
  expect(globals.map(({ name }) => name)).toEqual(expect.arrayContaining(["common_variable", "table", "numbers"]));
});

test("a global name in the code of an object can be a function, also when the assembly does not say it", async () => {
  const { image, nameAt } = await load("object-labels.o");
  expect(image.functionHints.map(({ address }) => nameAt(address))).toEqual(["start"]);
});

test("a thread variable is at its distance from the first one, or from the end of all", async () => {
  const { image, bytes } = await load("object-relocations.o");
  const at = (type: number) => {
    const { address } = elfOf(image)!.relocations.find((relocation) => relocation.type === type)!;
    return new DataView(bytes.buffer).getInt32(Number(findInFile(image.mappings, address)!.offset), true);
  };
  // `thread` is the second of two variables of 8 bytes.
  expect([at(21), at(23)]).toEqual([8, -8]);
});

test("gander says when it cannot read the relocations", async () => {
  const bytes = (await load("object.o")).file.slice();
  const view = new DataView(bytes.buffer);
  const headers = Number(view.getBigUint64(40, true));
  const types = Array.from({ length: view.getUint16(60, true) }, (_, i) => headers + i * 64 + 4);
  for (const at of types) if (view.getUint32(at, true) === 4) view.setUint32(at, 0x40000014, true); // what clang writes with --crel
  const result = loadImage(bytes);
  expect(result.kind === "loaded" && result.image.diagnostics.map(({ problem }) => problem).join()).toContain("gander does not read .rela");
});

test("a damaged object gives a result, and never throws", async () => {
  const good = (await load("object.o")).file;
  const headers = Number(new DataView(good.buffer).getBigUint64(40, true));
  for (let at = headers; at < good.length; at += 7) {
    const bytes = good.slice();
    bytes[at] = 0xff;
    bytes[at + 1] = 0x7f;
    expect(["loaded", "unsupported"]).toContain(loadImage(bytes).kind);
  }
});
