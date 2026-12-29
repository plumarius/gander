import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { address, hex } from "../../shared/index.ts";
import { analyzeImage, type OpenImage } from "../openImage.ts";
import { sizeOfData } from "../data/dataRows.ts";
import { describeValues } from "../inference/describeValues.ts";
import { findStrings } from "../search/strings.ts";
import { createListing } from "./listing.ts";
import { readCode } from "./readCode.ts";
import { describeAddress, placedText, referenceText } from "./reference.ts";

const decoder = await openDecoder();
const fixture = (name: string) => Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf", name)).bytes();
const hello = await fixture("hello");

async function open(bytes: Uint8Array): Promise<OpenImage | null> {
  const result = loadImage(bytes);
  return result.kind === "loaded" ? analyzeImage(decoder, result.image, await readDebugInfo(result.image, bytes), bytes) : null;
}

test("the listing of main names what each instruction points to", async () => {
  const opened = (await open(hello))!;
  const references = createListing(opened, opened.functions.at(address(0x1001690n))!).flatMap((row) => (row.kind === "instruction" && row.reference ? [row.reference] : []));
  expect(references.map(referenceText)).toEqual([
    "import missing", "0x10016af", "import missing", "import stderr", "sub_1001700", '"%d\\n"', "import fprintf", "import strtol",
  ]);
});

test("code can be read from any address, also in data, and a byte that is not code counts as one", async () => {
  const opened = (await open(hello))!;
  const read = (file: OpenImage, at: bigint, count: number) => readCode(file, address(at), count).map(({ address, text, reference }) => [hex(address), text, reference && referenceText(reference)]);
  const main = createListing(opened, opened.functions.at(address(0x1001690n))!).flatMap((row) => (row.kind === "instruction" ? [`${row.text.mnemonic} ${row.text.operands}`.trim()] : []));
  expect(read(opened, 0x1001690n, main.length).map(([, text]) => text!)).toEqual(main);

  // In .data: jmp to itself + 4, a byte that is not code, and ret. The jump goes to something that looks like text.
  const bytes = hello.slice();
  bytes.set(Uint8Array.fromHex("eb02 06 c3 41420000".replaceAll(" ", "")), 0x780);
  expect(read((await open(bytes))!, 0x1002780n, 4)).toEqual([
    ["0x1002780", "jmp 0x1002784", "0x1002784"], ["0x1002782", null, null], ["0x1002783", "ret", null], ["0x1002784", "add byte ptr [rax], al", null],
  ]);
  expect(read(opened, 0x1n, 4)).toEqual([]);
});

test("a number that is the address of a string shows it", async () => {
  const bytes = hello.slice();
  bytes.set(Uint8Array.fromHex("bfb80500019090"), 0x6af); // mov edi, 0x10005b8
  const opened = (await open(bytes))!;
  const row = createListing(opened, opened.functions.at(address(0x1001690n))!).find((row) => row.address === 0x10016afn);
  expect(row).toMatchObject({ text: { mnemonic: "mov" }, reference: { kind: "string", text: "%d\n" } });
});

test("a pointer whose bytes are letters is not a text, and short texts that are also addresses are", async () => {
  const opened = (await open(await fixture("pointer-text")))!;
  const start = opened.functions.at(address(0x414020n))!;
  const references = createListing(opened, start).flatMap((row) => (row.kind === "instruction" && row.reference ? [referenceText(row.reference)] : []));
  expect(references).toEqual([
    "vtable for Shape", "0x612020", "0x612038", "0x612048", // next to another pointer, with something that is not usual in a text, and to a function
    '"abc"', '"a text"', '"abb"', '"cab"', '"%bb"', '".ab"', "0x6120b8", "sub_41407e",
  ]);
  expect(findStrings(opened, "a").map(({ text }) => text)).toEqual(["a text", "abc", "abb", "cab", ".ab", "5Shape", "N10__cxxabiv117__class_type_infoE"]);
  expect([0x612020n, 0x612010n].map((at) => sizeOfData(opened, address(at)))).toEqual([8, 4]);
});

test("a text whose bytes look like a pointer is a text when the type of a parameter says it", async () => {
  const bytes = await fixture("pointer-text");
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  const show = { name: "?show@@YAHPEBDZZ", sourceName: "show", address: address(0x41407en), size: 6n, kind: "function", binding: "global", isHidden: false, table: "static", version: null } as const;
  const opened = analyzeImage(decoder, { ...loaded.image, symbols: [show] }, await readDebugInfo(loaded.image, bytes), bytes);
  const start = opened.functions.at(address(0x414020n))!;
  if (start.kind !== "code") throw new Error("it has no code");
  expect([...describeValues(opened, start).arguments.values()]).toEqual([['"%db"', "5"]]);
});

test("an instruction that stores an address shows the place and the address", async () => {
  const opened = (await open(await fixture("stored")))!;
  const rowOf = (start: bigint, at: bigint) => {
    const row = createListing(opened, opened.functions.at(address(start))!).find((row) => row.address === at)!;
    const read = readCode(opened, address(at), 1)[0]!;
    if (row.kind !== "instruction") throw new Error("it has no instruction");
    expect([read.reference, read.number]).toEqual([row.reference, row.number]);
    return [row.reference, row.number].map((found) => found && referenceText(found));
  };
  expect(rowOf(0x1001330n, 0x1001334n)).toEqual(["handler", "loud"]);
  expect(rowOf(0x1001350n, 0x1001354n)).toEqual(["quiet", null]);
  expect(rowOf(0x1001350n, 0x100135cn)).toEqual(['"worker"', null]);
  expect(rowOf(0x1001390n, 0x1001394n)).toEqual(["list", null]);
});

test("a number that is not aligned shows a function when one starts there", async () => {
  const bytes = hello.slice();
  bytes.set(Uint8Array.fromHex("bf011700019090"), 0x6af); // mov edi, 0x1001701
  bytes.set(Uint8Array.fromHex("e83b000000"), 0x6c1); // call 0x1001701
  const opened = (await open(bytes))!;
  const row = createListing(opened, opened.functions.at(address(0x1001690n))!).find((row) => row.address === 0x10016afn);
  expect(row).toMatchObject({ reference: { kind: "function", address: 0x1001701n } });
});

test("a slot shows the function whose address it has", async () => {
  const network = (await open(await fixture("network.so")))!;
  expect(describeAddress(network, address(0x2c00n))).toEqual({ kind: "function", address: address(0x1810n), name: "dial" });
});

test("what the code reads inside of a variable has a name, and a number that is there by chance does not", async () => {
  const globals = (await open(await fixture("globals")))!;
  const textsOf = (name: string) => createListing(globals, globals.functions.at(globals.names.find(name)[0]!)!).flatMap((row) => (row.kind === "instruction" && row.reference ? [placedText(row.reference)] : []));
  expect(textsOf("write_record")).toEqual(["0x414163d8 (record+0xe0)"]);

  const bytes = (await fixture("globals")).slice();
  const at = globals.names.find("write_word")[0]!;
  const { offset } = globals.image.mappings.flatMap(({ address: start, size, source }) => (source && at >= start && at < start + size ? [{ offset: Number(source.offset + at - start) }] : []))[0]!;
  bytes.set(Uint8Array.fromHex("b8d8634141c3"), offset); // mov eax, 0x414163d8
  const changed = (await open(bytes))!;
  const [row] = createListing(changed, changed.functions.at(at)!);
  expect(row).toMatchObject({ text: { mnemonic: "mov" }, reference: { kind: "address", address: 0x414163d8n } });
});

test("damaged files never throw or hang", async () => {
  const switches = await fixture("switches.so");
  let seed = 1;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  for (let run = 0; run < 1000; run++) {
    const bytes = (run % 4 < 2 ? hello : switches).slice();
    // Half of the runs damage only the code, or the tables of the switches and of the exceptions.
    const [from, size] = run % 2 === 0 ? [64, bytes.length - 64] : run % 4 === 1 ? [0x660, 288] : [0x4a8, 0x178];
    for (let i = 0; i < 8; i++) bytes[from + random(size)] = random(256);
    const opened = await open(bytes);
    for (const entry of opened?.functions ?? []) createListing(opened!, entry);
  }
});
