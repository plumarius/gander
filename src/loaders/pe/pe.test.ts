import { expect, test } from "bun:test";
import { join } from "node:path";
import { address } from "../../shared/index.ts";
import { type Image, peOf } from "../image/image.ts";
import type { UnwindInfo } from "../image/unwindInfo.ts";
import { nameInLibrary } from "./imports.ts";
import { loadPe, readCodeRules } from "./index.ts";

// Built from the source files next to it. The expected values come from llvm-readobj.
const library = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/pe/library.dll")).bytes();

function load(bytes: Uint8Array): Image {
  const result = loadPe(bytes);
  if (result.kind === "unsupported") throw new Error(result.reason);
  return result.image;
}

const image = load(library);
const RVA = 0x180000000n;
const at = (rva: number) => address(RVA + BigInt(rva));

test("the file says what it is, and which PDB is the one of this build", () => {
  expect(image.diagnostics).toEqual([]);
  expect(image).toMatchObject({
    platform: { processor: "x86-64", system: "windows", convention: "windows" }, type: "shared", ownName: "library.dll", entry: at(0x1120), fixedAddress: false,
    buildId: "4D5FF3552C490D4D4C4C44205044422E1", details: { format: "pe", pe: { debugFile: "library.pdb" } },
  });
});

test("an import can have a number and no name, and a delayed one is optional", () => {
  expect(image.libraries).toEqual(["log.dll", "KERNEL32.dll", "late.dll"]);
  expect(image.imports.map(({ name, optional, from, slots }) => [name, optional, from, slots])).toEqual([
    ["open_log", false, { kind: "library", library: "log.dll" }, [at(0x2340)]],
    ["#7", false, { kind: "library", library: "log.dll" }, [at(0x2348)]],
    ["ExitProcess", false, { kind: "library", library: "KERNEL32.dll" }, [at(0x2358)]],
    ["late", true, { kind: "library", library: "late.dll" }, [at(0x3010)]],
  ]);
});

test("an export can have a number and no name, and one of another library is not a symbol", () => {
  expect(image.symbols.map(({ name, address, kind }) => [name, address, kind])).toEqual([
    ["#12", at(0x10b0), "function"], ["again", at(0x11d2), "function"], ["choose", at(0x1160), "function"], ["choose_written", at(0x11e5), "function"], ["framed", at(0x1019), "function"], ["large", at(0x11a8), "function"], ["run", at(0x10e0), "function"], ["update", at(0x1060), "function"],
  ]);
  expect(image.details).toMatchObject({ pe: { forwarders: [{ name: "copy", to: "other.copy_it" }] } });
});

test("pointers and functions come from each table that has them", () => {
  expect(image.pointers).toHaveLength(13);
  expect(image.pointers).toContainEqual({ at: at(0x2098), to: at(0x10b0), slot: false });
  expect(image.constructors).toEqual([at(0x1110)]);
  const from = (origin: string) => image.functionHints.filter((hint) => hint.origin === origin).map(({ address }) => Number(address - RVA));
  expect(from("pointerCheck")).toEqual([0x1000, 0x1019, 0x1060, 0x10b0, 0x10d0, 0x10e0, 0x1110, 0x1120, 0x1140, 0x1150, 0x1160, 0x11a8, 0x11d2, 0x11e5]);
  expect(from("unwindTable")).toEqual([0x1000, 0x1019, 0x103e, 0x104e, 0x1060, 0x10b0, 0x10e0, 0x11a8, 0x11d2, 0x1262]);
});

test("GCC says where a call goes on after an exception", async () => {
  const { guardedCode } = load(await Bun.file(join(import.meta.dir, "../../../tests/fixtures/pe/throws.dll")).bytes());
  const [caught, destroyed] = guardedCode;
  expect(caught).toEqual({ start: at(0x1004), size: 7n, landingPad: at(0x1010) });
  expect(destroyed).toMatchObject({ start: at(0x1038), landingPad: at(0x105b) });
});

test("a file says where the first values of its thread variables are", async () => {
  const other = load(await Bun.file(join(import.meta.dir, "../../../tests/fixtures/pe/emulate.dll")).bytes());
  expect(peOf(other)!.threadData).toEqual({ start: at(0x4000), size: 12, zeros: 0, index: at(0x3000) });
  expect(peOf(image)!.threadData).toEqual({ start: at(0x3024), size: 1, zeros: 0, index: at(0x3028) });
});

test("the stack is right at each instruction, also in an epilogue and in a part of a function", () => {
  const rules = readCodeRules(library);
  const frames = (...places: number[]) => places.map((rva) => rules.frameAt(at(rva))?.frameAddress);
  const rsp = (offset: number) => ({ register: 7, offset: BigInt(offset) });
  const rbp = (offset: number) => ({ register: 6, offset: BigInt(offset) });
  // push rbx, push r12, sub rsp 40, the body, and then pop r12, pop rbx and ret
  expect(frames(0x1000, 0x1001, 0x1003, 0x1007, 0x1015, 0x1017, 0x1018)).toEqual([8, 16, 24, 64, 24, 16, 8].map(rsp));
  // push rbp, sub rsp 64, lea rbp, the body, and then pop rbp and a jump to another function
  expect(frames(0x1019, 0x101a, 0x101e, 0x1023, 0x1034, 0x1038, 0x1039)).toEqual([rsp(8), rsp(16), rsp(80), rbp(48), rbp(48), rsp(16), rsp(8)]);
  // The jump at the end of the part goes back to its function, so it is not an epilogue.
  expect(frames(0x104e, 0x1053)).toEqual([rsp(64), rsp(64)]);
  expect(rules.entryAt(at(0x1053))).toEqual({ start: at(0x104e), size: 7n, partOf: at(0x1000) });
  expect([rules.frameAt(at(0x10d0)), rules.entryAt(at(0x10d0))]).toEqual([null, null]); // it does not use the stack
});

test("the rules are also right with other jumps at the end, and with an entry that names another one", () => {
  const section = (name: string) => image.sections.find((each) => each.name === name)!;
  const [code, entries] = [".text", ".pdata"].map((name) => Number(section(name).offset)) as [number, number];
  const changed = (offset: number, ...bytes: number[]) => {
    const copy = library.slice();
    copy.set(bytes, offset);
    return readCodeRules(copy);
  };
  const height = (rules: UnwindInfo, rva: number) => rules.frameAt(at(rva))?.frameAddress;
  const rsp = (offset: number) => ({ register: 7, offset: BigInt(offset) });
  expect(height(changed(code + 0x39, 0x49, 0xff, 0xe0), 0x1038)).toEqual(rsp(16)); // jmp r8
  expect(height(changed(code + 0x39, 0xeb, 0xde), 0x1038)).toEqual(rsp(16)); // to its own start
  const first = Number(section(".pdata").address! - RVA) + 1; // the lowest bit says that it is not a record
  const other = changed(entries + 3 * 12 + 8, first & 0xff, first >> 8);
  expect([height(other, 0x104e), other.entryAt(at(0x104e))?.partOf]).toEqual([rsp(64), at(0x1000)]);
});

test("a file for another processor says which one", () => {
  const bytes = library.slice();
  const header = new DataView(bytes.buffer).getUint32(0x3c, true);
  new DataView(bytes.buffer).setUint16(header + 4, 0xaa64, true);
  expect(loadPe(bytes)).toEqual({ kind: "unsupported", reason: "the file is for ARM64, and gander only reads x86-64" });
});

test("damaged files never throw, and coverage always adds up to the file", () => {
  let seed = 1;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  const header = new DataView(library.buffer).getUint32(0x3c, true);
  let read = 0;
  for (let run = 0; run < 3000; run++) {
    const bytes = library.slice(0, run % 2 ? library.length : 0x400 + random(library.length - 0x400));
    // The first 24 bytes of the header say that it is a file that gander reads.
    for (let i = 0; i < 8; i++) bytes[header + 24 + random(bytes.length - header - 24)] = [0, 0x7f, 0xff, random(256)][random(4)]!;
    const result = loadPe(bytes);
    if (result.kind === "unsupported") continue;
    read++;
    expect(result.image.coverage.reduce((sum, { size }) => sum + size, 0n)).toBe(BigInt(bytes.length));
    const rules = readCodeRules(bytes);
    for (const { start } of result.image.codeExtents) rules.frameAt(start);
  }
  expect(read).toBeGreaterThan(2000);
});

test("a function that a program asks for by its number has its name when the library never changes the numbers", () => {
  // 30 is another function in another version of Windows.
  expect([nameInLibrary("OLEAUT32.dll", "#6"), nameInLibrary("WS2_32.dll", "#115"), nameInLibrary("ws2_32.dll", "#30"), nameInLibrary("user32.dll", "#6")]).toEqual(["SysFreeString", "WSAStartup", undefined, undefined]);
});
