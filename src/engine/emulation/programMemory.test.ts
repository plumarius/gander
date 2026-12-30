import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { startEmulator } from "../../emulator/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { fuzz } from "../fuzzing/fuzz.ts";
import { analyzeImage, type OpenImage } from "../openImage.ts";
import { parseArgument, parseFuzzArgument } from "./argument.ts";
import { Emulation } from "./emulation.ts";
import { describeEmulation } from "./report.ts";

const FIXTURES = join(import.meta.dir, "../../../tests/fixtures");
const channel = startEmulator();
const isBuilt = !("problem" in channel);
if (isBuilt) channel.close();
const emulatorTest = test.skipIf(!isBuilt);

async function read(path: string): Promise<OpenImage> {
  const bytes = await Bun.file(join(FIXTURES, path)).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind === "unsupported") throw new Error(loaded.reason);
  return analyzeImage(await openDecoder(), loaded.image, await readDebugInfo(loaded.image, bytes), bytes);
}

/** Each one is built from its memory.c. */
const [windows, linux] = await Promise.all([read("pe/memory.dll"), read("emulation/libmemory.so")]);

async function start(file: OpenImage, name: string, texts: readonly string[]): Promise<Emulation> {
  const given = texts.map((text) => parseArgument(text, file.names) as Exclude<ReturnType<typeof parseArgument>, { problem: string }>);
  const emulation = await Emulation.start(file, file.names.find(name)[0]!, given);
  if ("problem" in emulation) throw new Error(emulation.problem);
  return emulation;
}

/** The result as a number, or why the function stopped. */
async function emulate(file: OpenImage, name: string, ...texts: string[]): Promise<number | string> {
  const emulation = await start(file, name, texts);
  await emulation.run(20);
  const { stopped, result } = await describeEmulation(file, file.names.find(name)[0]!, emulation);
  emulation.target.close();
  return stopped === "it returned" ? Number(result) : stopped;
}

emulatorTest("a program for Windows changes its constants after it asks for that, and not before or after", async () => {
  expect(await emulate(windows, "change_constant")).toBe(42_02_04); // 2 is PAGE_READONLY, and 4 is PAGE_READWRITE
  expect(await emulate(windows, "write_constant")).toBe("it writes 0x180002000, and it cannot");
});

emulatorTest("VirtualQuery says what each part of the memory is", async () => {
  expect(await emulate(windows, "describe")).toBe(0b1111111);
  expect(await emulate(windows, "describe_states")).toBe(0b11111);
  expect(await emulate(windows, "walk")).toBe(1);
});

emulatorTest("memory of VirtualAlloc can be used only while the program has it", async () => {
  expect(await emulate(windows, "reserve")).toBe(101); // after it gives a page back and asks again, its bytes are zeros
  expect(await emulate(windows, "write_reserved")).toMatch(/^it writes 0x\w+ \(malloc\)/);
  expect(await emulate(windows, "write_free")).toMatch(/^it writes 0x\w+ \(malloc\)/);
  expect(await emulate(windows, "bad_calls")).toBe(0);
});

emulatorTest("a program can make code, change it after it ran, and never runs the old one", async () => {
  expect(await emulate(windows, "change_code", "11", "22", "33")).toBe(112233);
  expect(await emulate(linux, "change_code", "11", "22")).toBe(1122);
  expect(await emulate(linux, "copy_code", "11", "22")).toBe(1122);
  expect(await emulate(windows, "change_heap_code", "11", "22")).toBe(1122);
  for (const name of ["run_data", "run_free"]) expect(await emulate(windows, name)).toMatch(/^it jumps to 0x\w+ \(malloc\), which has no code$/);
});

emulatorTest("going back also takes back the code that the program made", async () => {
  const emulation = await start(linux, "change_code", ["11", "22"]);
  await emulation.run(20);
  const steps = emulation.steps;
  for (const part of [0.9, 0.6, 0.3]) {
    await emulation.goBackTo(Math.floor(steps * part));
    await emulation.run(20);
    expect(emulation.steps).toBe(steps);
    expect((await describeEmulation(linux, linux.names.find("change_code")[0]!, emulation)).result).toBe("0x462");
  }
  emulation.target.close();
});

emulatorTest.each(["check_made_code", "check_made_place"])("each input of the fuzzer runs the code that it made: %s", async (name) => {
  const given = ["input", "size"].map((text) => parseFuzzArgument(text, windows.names) as Exclude<ReturnType<typeof parseFuzzArgument>, { problem: string }>);
  for (const _ of windows.functions.discover());
  const found = await fuzz(windows, windows.names.find(name)[0]!, given, { seconds: 1, jobs: 1, random: 1, seeds: [new TextEncoder().encode("a")] });
  if ("problem" in found) throw new Error(found.problem);
  expect(found.blocks.map(({ ran, all }) => all - ran)).toEqual([1]); // it writes to 0, after it ran the code of another input
});

emulatorTest("mprotect of Linux changes the pages, and never gives the bytes after a block of malloc", async () => {
  expect(await emulate(linux, "write_guard")).toMatch(/^it writes 0x\w+ \(malloc\)/);
  expect(await emulate(linux, "write_after_block")).toMatch(/right after the 24 bytes that malloc gave$/);
  expect(await emulate(linux, "bad_calls")).toBe(1);
});
