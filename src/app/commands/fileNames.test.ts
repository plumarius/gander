import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { PROGRAM, STORES, WRITES } from "../../debugger/testServer.ts";
import { openDecoder } from "../../decoder/index.ts";
import { analyzeImage, type Condition, LibraryStore, type MemoryQuestion, parseCondition, parseMemoryQuestion, qemuProgram, runProgram } from "../../engine/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { address, hex } from "../../shared/index.ts";
import { fileNames } from "./fileNames.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));
const hasQemu = await hasImage();

async function open(path: string) {
  const bytes = await Bun.file(path).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return analyzeImage(await openDecoder(), loaded.image, await readDebugInfo(loaded.image, bytes), bytes);
}

test("a name has the size of the variable that starts there", async () => {
  const names = fileNames(await open(WRITES));
  expect(names.find("counter")).toBe(0x404080n as never);
  expect([names.sizeAt(address(0x404080n)), names.sizeAt(address(0x404081n)), names.has(address(0x404081n)), names.has(address(0x10n))]).toEqual([8, null, true, false]);
  expect(names.find("nothing")).toEqual({ problem: "there is nothing at nothing. No name has these letters. The command imports shows what the file uses of libraries" });
});

test("a name that is not there says which ones are near, and a number without 0x is decimal", async () => {
  const names = fileNames(await open(WRITES));
  expect(names.find("count")).toEqual({ problem: "there is nothing at count. Names with these letters: counter" });
  expect(names.find("COUNTE+0x4")).toEqual({ problem: "there is nothing at COUNTE+0x4. Names with these letters: counter" });
  expect(names.find("c")).toEqual({ problem: "there is nothing at c. The command search finds names" });
  expect(names.find(`${0x404080}`)).toBe(address(0x404080n));
  expect(names.find("7")).toEqual({ problem: "there is nothing at 7. The command mappings shows which addresses there are" });
});

test.skipIf(!hasQemu)("a program can stop at its first instruction, and gives the part of the memory that it has", async () => {
  const program = await open(STORES);
  const entry = program.image.entry!;
  const { address: start, size } = program.image.mappings.at(-1)!;
  const end = (start + size + 4095n) / 4096n * 4096n; // the process has nothing in the next page
  const run = async (condition: string | null) => {
    const names = fileNames(program);
    const stops = await runProgram(program, STORES, await qemuProgram(program.image, STORES, []), async () => null, new LibraryStore(folder), {
      places: [{ text: "_start", address: entry }], condition: condition === null ? null : parseCondition(condition, names) as Condition, reads: [parseMemoryQuestion(`${hex(address(end - 16n))}:64`, names) as MemoryQuestion], stops: 9, seconds: 20,
    }, () => {});
    if ("problem" in stops) throw new Error(stops.problem);
    return stops;
  };
  const [first, last] = await run(null);
  expect(first).toMatchObject({ stopped: "it got to _start", address: entry });
  expect(first!.memory).toMatchObject([{ bytes: { length: 16 }, cutFrom: 64n, problem: null }]);
  expect(last!.notes).toEqual([]);
  const [only] = await run("hit>=2");
  expect(only!.notes).toEqual(["--if left out 1 stops at the places of --at"]);
}, 180_000);

test.skipIf(!hasQemu)("a place of the file is the same one in a program that moved", async () => {
  const program = await open(PROGRAM);
  const main = program.names.find("main")[0]!;
  const names = fileNames(program);
  const condition = parseCondition("u32[main]==0xfa1e0ff3 && u32[handled]==0", names) as Condition; // endbr64
  const reads = ["main:4", `${hex(main)}:4`, "handled", "u64[rdi*0]:4"].map((text) => parseMemoryQuestion(text, names) as MemoryQuestion);
  const stops = await runProgram(program, PROGRAM, await qemuProgram(program.image, PROGRAM, [], { words: "" }), async () => null, new LibraryStore(folder), { places: [{ text: "main", address: main }], condition, reads, stops: 1, seconds: 20 }, () => {});
  if ("problem" in stops) throw new Error(stops.problem);
  const [byName, byAddress, variable, nowhere] = stops[0]!.memory;
  expect(byName).toMatchObject({ bytes: program.memory.read(main, 4), problem: null });
  expect(byName!.address).not.toBe(main);
  expect(byAddress).toEqual({ ...byName!, read: hex(main) });
  expect(nowhere).toMatchObject({ address: null, bytes: null, problem: "the process does not have the memory that says where it is" });
  expect(variable).toMatchObject({ bytes: new Uint8Array(4), problem: null });
}, 180_000);
