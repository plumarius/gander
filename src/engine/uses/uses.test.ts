import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { analyzeImage } from "../openImage.ts";
import { locate } from "../session/place.ts";
import { describeUse, placeText } from "./describeUse.ts";
import { findUses } from "./findUses.ts";

const decoder = await openDecoder();

/** Gives the uses of a name or an address in a fixture. The expected ones come from llvm-objdump. */
async function open(name: string, change: (bytes: Uint8Array) => void = () => {}) {
  const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf", name)).bytes();
  change(bytes);
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  const opened = analyzeImage(decoder, loaded.image, await readDebugInfo(loaded.image, bytes), bytes);
  return (text: string) => findUses(opened, locate(opened, opened.names.find(text)[0]!)!).map((use) => {
    const described = describeUse(opened, use);
    return `${use.from.toString(16)} ${described.how} ${placeText(described)}`;
  });
}

test("code uses functions and data in different ways", async () => {
  const hello = await open("hello");
  expect(hello("0x1001700")).toEqual(["10016c1 call main+0x31"]);
  expect(hello("0x10005b8")).toEqual(["10016c6 address main+0x36"]);
  expect((await open("values.so"))("count.calls")).toEqual(["15f4 read count+0x4", "15fd write count+0xd"]);
});

test("a number is a use of a function that is not aligned, when something else finds the function", async () => {
  const change = (call: string) => (bytes: Uint8Array) => {
    bytes.set(Uint8Array.fromHex("bf011700019090"), 0x6af); // mov edi, 0x1001701
    bytes.set(Uint8Array.fromHex(call), 0x6c1); // call 0x1001701 or 0x1001700
  };
  expect((await open("hello", change("e83b000000")))("0x1001701")).toEqual(["10016af address main+0x1f", "10016c1 call main+0x31"]);
  expect((await open("hello", change("e83a000000")))("0x1001700")).toEqual(["10016c1 call main+0x31"]);
});

test("a pointer in the data is a use, also to the middle of a variable", async () => {
  const values = await open("values.so");
  expect(values("twice")).toEqual(["3708 pointer table+0x28"]);
  expect(values("table")).toEqual(["3960 pointer chosen"]);
});

test("a call through a stub is a use of the function behind it", async () => {
  const network = await open("network.so");
  const uses = ["19d0 call main+0x10", "2c00 pointer .got.plt+0x18"];
  expect(network("dial")).toEqual(uses);
  expect(network("0x19f0")).toEqual(uses);
  // call [0x2c00] and a nop in the place of the call and of what follows it.
  const direct = await open("network.so", (bytes) => bytes.set(Uint8Array.fromHex("ff152a12000090"), 0x9d0));
  expect(direct("dial")).toEqual(uses);
});

test("the value of an aligned pointer counts in an image that never moves, but not in a table of the file", async () => {
  const write = (at: number) => (bytes: Uint8Array) => new DataView(bytes.buffer).setBigUint64(at, 0x1001700n, true);
  expect((await open("hello", write(0x780)))("0x1001700")).toEqual(["10016c1 call main+0x31", "1002780 pointer .tdata"]);
  // The relocations have the places of the imports.
  expect((await open("hello"))("0x1002920")).toEqual(["10016d4 call main+0x44"]);
});

test("a number is an address of data only in an image that never moves", async () => {
  // mov edi, 0x10005b8 in the place of a load of 7 bytes, and nops.
  const hello = await open("hello", (bytes) => bytes.set(Uint8Array.fromHex("bfb80500019090"), 0x6af));
  expect(hello("0x10005b8")).toEqual(["10016af address main+0x1f", "10016c6 address main+0x36"]);
  // mov edi, 0x540, which is the address of a string in an image that can move.
  const values = await open("values.so", (bytes) => bytes.set(Uint8Array.fromHex("bf40050000"), 0x5e0));
  expect(values("0x540")).toEqual((await open("values.so"))("0x540"));
  // The start of the image has the header of the file, and numbers such as 0x1000000 are common.
  const header = await open("hello", (bytes) => bytes.set(Uint8Array.fromHex("bf000000019090"), 0x6af));
  expect(header("0x1000000")).toEqual([]);
});

test("an address that the code stores, compares or pushes as a number is a use", async () => {
  const stored = await open("stored");
  expect(stored("quiet")).toEqual(["1001354 address fill+0x4", "1001376 address is_quiet+0x6"]);
  expect(stored("loud")).toEqual(["1001334 address install+0x4", "1001414 address pass+0x14"]);
  expect(stored("handler")).toEqual(["1001334 write install+0x4"]); // the same instruction uses both
  expect(stored("list")).toEqual(["1001394 write empty+0x4"]); // list.next = &list
  // mov qword ptr [rip + 0x1099], 0x1002440 is list.next = &list.run, so the two addresses are not the same.
  const other = await open("stored", (bytes) => bytes.set([0x40], 0x39b));
  expect(other("list")).toEqual(["1001394 write empty+0x4"]);
});

test("a number of 4 bytes is not an address, and one in an access with an index is", async () => {
  // nop; mov dword ptr [rdi + 8], 0x1001310
  expect((await open("stored", (bytes) => bytes.set([0x90], 0x354)))("quiet")).toEqual(["1001376 address is_quiet+0x6"]);
  // mov qword ptr [rdi + 0x1002430], 0x1002440, which is handler[i] = &list.run
  const indexed = await open("stored", (bytes) => bytes.set(Uint8Array.fromHex("48c7873024000140240001"), 0x334));
  expect(indexed("list")).toEqual(["1001334 address install+0x4", "1001394 write empty+0x4"]);
  expect(indexed("handler")).toEqual(["1001334 write install+0x4"]);
});

test("a register that the code compares with a number uses functions, but not data", async () => {
  // cmp rax, <number>, in the place of cmp qword ptr [rdi + 8], 0x1001310. A loop compares with the end of a variable, where `list` can start.
  const compare = (number: string) => open("stored", (bytes) => bytes.set(Uint8Array.fromHex(`483d${number}6690`), 0x376));
  expect((await compare("10130001"))("quiet")).toContain("1001376 address is_quiet+0x6");
  expect((await compare("38240001"))("list")).toEqual(["1001394 write empty+0x4"]);
});

test("an access with an index uses the variable of the address in the instruction", async () => {
  const indexed = await open("indexed");
  expect(indexed("numbers")).toEqual(["1001334 read number+0x4", "1001384 address place+0x4", "10013ec address sum+0x4c", "1001409 read sum+0x69", "10014b0 address sum+0x110"]);
  expect(indexed("record")).toEqual(["1001374 write part+0x4"]);
  // `numbers[i - 1]` has an address inside `before`, but does not use it.
  expect(indexed("before")).toEqual([]);
  // movzx eax, byte ptr [rip + 0x11ca], in the place of the one with an index, reads the same address inside `before`.
  const direct = await open("indexed", (bytes) => bytes.set(Uint8Array.fromHex("0fb605ca110000"), 0x327));
  expect(direct("before")).toEqual(["1001327 read letter+0x7"]);
});

test("an import is used through its stub and through the place of its address", async () => {
  const hello = await open("hello");
  expect(hello("fprintf")).toEqual(["10016d4 call main+0x44"]);
  expect(hello("stderr")).toEqual(["10016af read main+0x1f"]); // it has no stub
});

test("the jumps inside a function are not uses of it", async () => {
  const switches = await open("switches.so");
  expect(switches("checked")).toEqual([]);
});

test("a function that calls itself is a use", async () => {
  // The call to 0x1001700 at 0x10016c1 goes to its own function, 0x1001690.
  const uses = await open("hello", (bytes) => new DataView(bytes.buffer).setInt32(0x6c2, 0x1001690 - 0x10016c6, true));
  expect(uses("0x1001690")).toContain("10016c1 call main+0x31");
});

test("an address without uses gives nothing", async () => {
  expect((await open("hello"))("0x1002940")).toEqual([]);
});

test("the last letters of a text are not a pointer, in an image that never moves", async () => {
  // 0x402650 is "P&@", and here it comes after "01234567".
  const write = (before: string) => (bytes: Uint8Array) => {
    bytes.set(Buffer.from(`${before}P&@\0\0\0\0\0`), 0x3030);
  };
  expect((await open("../debugger/heap", write("01234567")))("main").filter((use) => use.includes("pointer"))).toEqual([]);
  expect((await open("../debugger/heap", write("\0\0\0\0\0\0\0\0")))("main").filter((use) => use.includes("pointer"))).toEqual(["403038 pointer .rodata+0x38"]);
});
