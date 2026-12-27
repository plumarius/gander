import { expect, test } from "bun:test";
import { join } from "node:path";
import { address } from "../../shared/index.ts";
import { elfOf, type Image } from "../image/image.ts";
import { ElfFile } from "./elfFile.ts";
import { describePointers } from "./imports.ts";
import { loadElf } from "./index.ts";
import { describeSections } from "./sections.ts";

// Built from the source files next to them. The expected values come from llvm-readelf.
const fixture = (name: string) => Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf", name)).bytes();
const hello = await fixture("hello");

function load(bytes: Uint8Array): Image {
  const result = loadElf(bytes);
  if (result.kind === "unsupported") throw new Error(result.reason);
  return result.image;
}

test("imports have their library, version and slots", () => {
  const libc = { kind: "named", library: "libc.so.6", version: "GLIBC_2.2.5" } as const;
  const { imports, diagnostics } = load(hello);
  expect(diagnostics).toEqual([]);
  expect(imports).toEqual([
    { name: "__libc_start_main", sourceName: "__libc_start_main", kind: "function", optional: false, from: { ...libc, version: "GLIBC_2.34" }, slots: [address(0x10028e8n)] },
    { name: "missing", sourceName: "missing", kind: "unknown", optional: true, from: { kind: "any" }, slots: [address(0x10028f0n), address(0x1002918n)] },
    { name: "stderr", sourceName: "stderr", kind: "data", optional: false, from: libc, slots: [address(0x10028f8n)] },
    { name: "fprintf", sourceName: "fprintf", kind: "function", optional: false, from: libc, slots: [address(0x1002920n)] },
    { name: "strtol", sourceName: "strtol", kind: "function", optional: false, from: libc, slots: [address(0x1002928n)] },
    { name: "strlen", sourceName: "strlen", kind: "function", optional: false, from: libc, slots: [address(0x1002930n)] },
    { name: "__tls_get_addr", sourceName: "__tls_get_addr", kind: "function", optional: false, from: { kind: "named", library: "ld-linux-x86-64.so.2", version: "GLIBC_2.3" }, slots: [] },
  ]);
});

test("a file without symbols still says where its functions start", () => {
  const { symbols, functionHints } = load(hello);
  expect(symbols).toEqual([]);
  expect(functionHints).toEqual([
    { address: address(0x1001660n), origin: "entry" },
    { address: address(0x1001660n), origin: "unwindTable" },
    { address: address(0x1001690n), origin: "unwindTable" },
    { address: address(0x1001700n), origin: "unwindTable" },
  ]);
});

test("unwind records say where functions end, and where an exception continues", async () => {
  const { codeExtents, guardedCode, pointers } = load(await fixture("switches.so"));
  expect(codeExtents).toContainEqual({ start: address(0x1730n), size: 9n }); // it has no symbol
  expect(guardedCode).toEqual([{ start: address(0x1706n), size: 5n, landingPad: address(0x1712n) }]);
  expect(pointers).toEqual([{ at: address(0x2780n), to: address(0x1730n), slot: false }]);
  expect(load(await fixture("network.so")).pointers).toContainEqual({ at: address(0x2c00n), to: address(0x1810n), slot: true });
});

test("constructors are in the order in which they run, also in a program without a dynamic table", async () => {
  const { constructors, symbols } = load(await fixture("prepare.so"));
  expect(constructors.map((at) => symbols.find(({ address }) => address === at)?.name)).toEqual(["fill_table", "needs_library", "add_one"]);
  const { constructors: ofStatic, symbols: names } = load(await fixture("own-malloc"));
  expect(ofStatic.map((at) => names.find(({ address }) => address === at)?.name)).toEqual(["count_start"]);
});

test("a file without section headers gives the same image, except for its sections", () => {
  const bytes = hello.slice();
  bytes.fill(0, 0x28, 0x30); // where the section headers are
  bytes.fill(0, 0x3c, 0x40); // how many there are, and which one has the names
  const { sections, coverage, ...stripped } = load(bytes);
  const { sections: _, coverage: __, ...whole } = load(hello);
  expect(sections).toEqual([]);
  expect(coverage.some(({ kind }) => kind === "unknown")).toBe(true);
  expect(stripped).toEqual(whole);
});

test("the build ID is found when only a section has it", () => {
  const bytes = hello.slice();
  const lastSegment = 0x40 + 10 * 56;
  bytes[lastSegment] = 0; // it had type 4, notes
  expect(load(bytes).buildId).toBe("1234567890abcdef");
});

test("a cut file gives what is left, and says what is missing", () => {
  const { imports, sections, diagnostics } = load(hello.subarray(0, 0x900));
  expect(imports).toHaveLength(7);
  expect(sections).toEqual([]);
  expect(diagnostics).toContainEqual({ part: "section headers", problem: "24 of 24 entries are outside the file" });
});

test("code that is mapped more than once is read once", () => {
  const bytes = hello.slice();
  const [code, data] = [0x40 + 3 * 56, 0x40 + 4 * 56];
  bytes.copyWithin(data, code, code + 56);
  const whole = new DataView(bytes.buffer);
  for (const at of [code, data]) for (const size of [32, 40]) whole.setBigUint64(at + size, 0x1000n, true);
  const { mappings, diagnostics } = load(bytes);
  expect(mappings.filter(({ permissions }) => permissions.execute).map(({ source }) => source !== null)).toEqual([true, false]);
  expect(diagnostics).toContainEqual(expect.objectContaining({ part: "program headers", problem: expect.stringContaining("left out") }));
});

test("damaged files never throw, and coverage always adds up to the file", async () => {
  const files = [hello, await fixture("relocations-relr.so"), await fixture("relocations-android.so")];
  let seed = 1;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  for (let run = 0; run < 2000; run++) {
    const file = files[run % files.length]!;
    const bytes = file.slice(0, run % 2 ? file.length : random(file.length));
    for (let i = 0; i < 8; i++) bytes[4 + random(bytes.length)] = [0, 0x7f, 0xff, random(256)][random(4)]!;
    const result = loadElf(bytes);
    if (result.kind === "unsupported") continue;
    expect(result.image.coverage.reduce((sum, { size }) => sum + size, 0n)).toBe(BigInt(bytes.length));
  }
});

test("the code where a signal handler returns starts one byte after its unwind record", async () => {
  const { functionHints, codeExtents } = load(await fixture("signal.so"));
  const start = address(0x1311n);
  expect(functionHints.filter(({ origin }) => origin === "unwindTable").at(-1)).toEqual({ address: start, origin: "unwindTable" });
  expect(codeExtents).toContainEqual({ start, size: 9n });
});

test("each format of relocations gives the same pointers", async () => {
  // The table has 72 pointers, a gap of 3, and one more. Each file has it at another address.
  const pointers = async (name: string) => {
    const { pointers, diagnostics } = load(await fixture(name));
    expect(diagnostics).toEqual([]);
    const table = pointers.filter(({ slot }) => !slot);
    const [first, second] = table;
    return table.map(({ at, to }) => [at - first!.at, to === first!.to ? "one" : to === second!.to ? "two" : to]);
  };
  const expected = [...Array.from({ length: 72 }, (_, i) => [BigInt(i * 8), i % 2 ? "two" : "one"]), [75n * 8n, "two"]];
  expect(await pointers("relocations-relr.so")).toEqual(expected);
  expect(await pointers("relocations-android.so")).toEqual(expected);
});

test("a place of the .got is only for the code to reach something, also when nothing outside can replace it", () => {
  const sections = [{ name: ".data.rel.ro", address: address(0x2000n), size: 16n }, { name: ".got", address: address(0x2010n), size: 16n }];
  const relocations = [0x2008n, 0x2010n, 0x2018n, 0x2020n].map((at) => ({ address: address(at), type: 8, symbol: 0, addend: 0x1000n }));
  expect(describePointers([], relocations, sections).map(({ slot }) => slot)).toEqual([false, true, true, false]);
});

test("the zeros of the variables of a thread have no address, because the next section has the same one", () => {
  const section = { type: 8, address: 0x2000n, offset: 0n, size: 16n, link: 0, info: 0, alignment: 8n };
  const sections = describeSections(new ElfFile(hello), [{ ...section, name: ".tbss", flags: 0x403n }, { ...section, name: ".bss", flags: 3n }]);
  expect(sections.map(({ address }) => address)).toEqual([null, address(0x2000n)]);
});

test("a static program says which function chooses another one", async () => {
  const image = load(await fixture("relocations-static"));
  const { functionHints, choices } = image;
  expect(elfOf(image)!.relocations).toEqual([{ address: address(0x203568n), type: 37, symbol: 0, addend: 0x2012c0n }]);
  expect(functionHints).toContainEqual({ address: address(0x2012c0n), origin: "resolver" });
  expect(choices).toEqual([{ slot: address(0x203568n), resolver: address(0x2012c0n) }]);
});

test("a file with only debug information has the addresses of the code, and does not take other bytes for it", async () => {
  const image = load(await fixture("shapes.debug"));
  const { mappings, functionHints, diagnostics } = image;
  const program = load(await fixture("shapes.so"));
  expect(mappings).toEqual(program.mappings.map((mapping) => ({ ...mapping, source: null })));
  expect(functionHints.filter(({ origin }) => origin !== "symbol")).toEqual([]);
  expect(elfOf(image)!.interpreter).toBeNull();
  expect(diagnostics).toEqual([{ part: "file", problem: "it only has debug information. The code and the data are in the file of the program" }]);
});

test("the unwind records are found without the table of the index, and without the index", async () => {
  const file = await fixture("records");
  const view = new DataView(file.buffer, file.byteOffset);
  const count = view.getUint16(56, true);
  const index = Array.from({ length: count }, (_, i) => 64 + i * 56).find((at) => view.getUint32(at, true) === 0x6474e550)!;
  const withTable = load(file);
  expect(withTable.codeExtents.length).toBeGreaterThan(0);

  const withoutTable = file.slice();
  withoutTable.set([0xff, 0xff], Number(view.getBigUint64(index + 8, true)) + 2);
  const withoutIndex = file.slice();
  withoutIndex.set([0, 0, 0, 0], index);
  for (const bytes of [withoutTable, withoutIndex]) {
    const { functionHints, codeExtents, diagnostics } = load(bytes);
    expect(diagnostics).toEqual([]);
    expect(functionHints).toEqual(withTable.functionHints);
    expect(codeExtents).toEqual(withTable.codeExtents);
  }
});
