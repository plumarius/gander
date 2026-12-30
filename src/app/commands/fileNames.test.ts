import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { PROGRAM, STORES, WRITES } from "../../debugger/testServer.ts";
import { openDecoder } from "../../decoder/index.ts";
import { analyzeImage, type Condition, LibraryStore, type MemoryQuestion, parseCondition, parseMemoryQuestion, qemuProgram, readStopPoints, runProgram, type StopPoints } from "../../engine/index.ts";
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

/** What `--at` reads from one text. */
async function find(text: string, path = WRITES) {
  const program = await open(path);
  const found = readStopPoints(program, path, [text], fileNames(program));
  return "problem" in found ? found : found.all[0]!;
}

test("what to watch is a variable, a place with a size, or an address of the process", async () => {
  expect(await find("write:counter")).toMatchObject({ text: "counter", at: { path: WRITES, address: 0x404080n }, size: 8 });
  expect(await find("write:name")).toMatchObject({ size: 16 });
  expect(await find("write:name+0x4:2")).toMatchObject({ text: "name+0x4", at: { address: 0x404074n }, size: 2 });
  expect(await find("write:0x7f3a10:0x10")).toMatchObject({ text: "0x7f3a10", at: 0x7f3a10n, size: 16 }); // the file does not have it
});

test("the place can be a sum, in the file and out of it", async () => {
  expect(await find("write:0x567960+0x150:4")).toEqual({ kind: "write", text: "0x567960+0x150", at: address(0x567ab0n), size: 4 });
  expect(await find("write:0x404070+0x10")).toMatchObject({ at: { path: WRITES, address: 0x404080n }, size: 8 });
  expect(await find("write:name+4*2:2")).toMatchObject({ at: { path: WRITES, address: 0x404078n }, size: 2 });
});

test("without debug information, the symbol says the size", async () => {
  expect(await find("write:flag", join(WRITES, "../../elf/globals"))).toMatchObject({ text: "flag", size: 30 });
});

test("a place that gander cannot watch says what is missing", async () => {
  const problem = async (text: string) => (await find(text) as { problem: string }).problem;
  expect(await problem("write:")).toContain("has no place");
  expect(await problem("write:0x7f3a10")).toBe("gander does not know how many bytes 0x7f3a10 has. Say it, as in write:0x7f3a10:8");
  expect(await problem("write:counter:0")).toContain("has to be from 1 to 4096 bytes");
  expect(await problem("write:nothing")).toContain("nothing");
  expect(await problem("write:counter+0x100000:8")).toContain("there is nothing at counter+0x100000");
  for (const place of ["rsp+8", "0x10-0x20", "u64[0x404080]"]) expect(await problem(`write:${place}:8`)).toContain(`there is nothing at ${place}`);
});

test.skipIf(!hasQemu)("a program can stop at its first instruction, and gives the part of the memory that it has", async () => {
  const program = await open(STORES);
  const entry = program.image.entry!;
  const { address: start, size } = program.image.mappings.at(-1)!;
  const end = (start + size + 4095n) / 4096n * 4096n; // the process has nothing in the next page
  const run = async (condition: string | null) => {
    const names = fileNames(program);
    const stops = await runProgram(program, STORES, await qemuProgram(program.image, STORES, []), async () => null, new LibraryStore(folder), {
      stopAt: readStopPoints(program, STORES, ["_start"], names) as StopPoints, condition: condition === null ? null : parseCondition(condition, names) as Condition, reads: [parseMemoryQuestion(`${hex(address(end - 16n))}:64`, names) as MemoryQuestion], stops: 9, seconds: 20,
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
  const stops = await runProgram(program, PROGRAM, await qemuProgram(program.image, PROGRAM, [], { words: "" }), async () => null, new LibraryStore(folder), { stopAt: readStopPoints(program, PROGRAM, ["main"], names) as StopPoints, condition, reads, stops: 1, seconds: 20 }, () => {});
  if ("problem" in stops) throw new Error(stops.problem);
  const [byName, byAddress, variable, nowhere] = stops[0]!.memory;
  expect(byName).toMatchObject({ bytes: program.memory.read(main, 4), problem: null });
  expect(byName!.address).not.toBe(main);
  expect(byAddress).toEqual({ ...byName!, read: hex(main) });
  expect(nowhere).toMatchObject({ address: null, bytes: null, problem: "the process does not have the memory that says where it is" });
  expect(variable).toMatchObject({ bytes: new Uint8Array(4), problem: null });
}, 180_000);
