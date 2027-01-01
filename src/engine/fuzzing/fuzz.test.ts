import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { startEmulator } from "../../emulator/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { type Argument, parseArgument, parseFuzzArgument } from "../emulation/argument.ts";
import { Emulation } from "../emulation/emulation.ts";
import { describeEmulation } from "../emulation/report.ts";
import { analyzeImage } from "../openImage.ts";
import { dangerOf, fuzz, withInput } from "./fuzz.ts";

async function openFixture(name: string) {
  const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf", name)).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  const open = analyzeImage(await openDecoder(), loaded.image, await readDebugInfo(loaded.image, bytes), bytes);
  for (const _ of open.functions.discover());
  return open;
}
// Built from fuzz.c and fuzz_long.c.
const open = await openFixture("fuzz.so");
const long = await openFixture("fuzz_long.so");

const channel = startEmulator();
const isBuilt = !("problem" in channel);
if (isBuilt) channel.close();
const emulatorTest = test.skipIf(!isBuilt);

const functionAt = (name: string) => open.names.find(name)[0]!;
function read<T extends object>(texts: readonly string[], how: (text: string, names: typeof open.names) => T | { problem: string }): T[] {
  return texts.map((text) => {
    const argument = how(text, open.names);
    if ("problem" in argument) throw new Error(argument.problem as string);
    return argument;
  });
}

async function emulate(name: string, given: readonly Argument[]) {
  const emulation = await Emulation.start(open, functionAt(name), given);
  if ("problem" in emulation) throw new Error(emulation.problem);
  await emulation.run(20);
  const report = await describeEmulation(open, functionAt(name), emulation);
  emulation.target.close();
  return report;
}

async function find(name: string, texts: readonly string[], { program = open, seconds = 1.5, results = {}, seeds = [] }: { program?: typeof open; seconds?: number; results?: Record<string, bigint>; seeds?: string[] } = {}) {
  const given = read(texts, parseFuzzArgument);
  const inputs: Uint8Array[] = [];
  const result = await fuzz(program, program.names.find(name)[0]!, given, {
    seconds, jobs: 2, random: 1, results: new Map(Object.entries(results)), seeds: seeds.map((seed) => new TextEncoder().encode(seed)), onInput: (input) => void inputs.push(input),
  });
  if ("problem" in result) throw new Error(result.problem);
  return { ...result, given, kept: inputs };
}

/** They run for some seconds, and the computer can do other things too. */
const TIME = 30_000;

emulatorTest("it finds a bug behind a text and a number that it has to work out, and emulate shows the same", async () => {
  const { places, runs, inputs, kept, given } = await find("read_image", ["input", "size"]);
  expect(places).toHaveLength(1);
  const [{ where, stopped, shortest, isUnfinished, how }] = places as [typeof places[number]];
  expect({ where, how, isUnfinished }).toEqual({ where: expect.stringMatching(/^read_image\+0x/), how: "read", isUnfinished: false });
  expect(new TextDecoder().decode(shortest.subarray(0, 4))).toBe("IMG1");
  expect(await emulate("read_image", withInput(given, shortest))).toMatchObject({ where, stopped });
  expect(stopped).toBe(`it reads argument 1+0x${shortest.length.toString(16)}, and argument 1 has ${shortest.length} bytes`);
  expect(runs).toBeGreaterThan(1000);
  expect(kept.length).toBeGreaterThan(inputs); // also the ones that stop it
}, TIME);

emulatorTest("it says nothing about a function without the bug, which it also runs whole", async () => {
  const { places, blocks } = await find("read_image_right", ["input", "size"]);
  expect(places).toEqual([]);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]!.ran).toBe(blocks[0]!.all);
}, TIME);

emulatorTest("the size can go on the stack", async () => {
  const { places } = await find("seventh", ["1", "2", "3", "4", "5", "input", "size"], { seconds: 1 });
  expect(places.map(({ stopped }) => stopped)).toEqual(["it reads argument 6+0x4, and argument 6 has 4 bytes"]);
}, TIME);

emulatorTest("a text has a zero. A call that ends the program is a place only when it says that something is wrong", async () => {
  const { places } = await find("run_command", ["text"]);
  expect(places.map(({ stopped, isUnfinished }) => ({ stopped, isUnfinished })).sort((a, b) => (a.stopped < b.stopped ? -1 : 1))).toEqual([
    { stopped: "it calls the import abort", isUnfinished: false }, { stopped: "it calls the import from_another_library", isUnfinished: true },
  ]);
  const answered = await find("run_command", ["text"], { seconds: 1, results: { from_another_library: 1n }, seeds: ["library"] });
  expect(answered.places.map(({ stopped }) => stopped)).toContain("it reads 0x10, and it cannot");
}, TIME);

emulatorTest("a lost return address is one place, and int3 is no system call", async () => {
  const { places } = await find("smash", ["input", "size"], { seconds: 1, seeds: ["A".repeat(64)] });
  expect(places.filter(({ how }) => how === "execute")).toEqual([expect.objectContaining({ where: null, stopped: expect.stringContaining("which has no code") })]);
  // An input can also go to the zeros after the code, which are in the same page and in no part of the file.
  await find("smash", ["input", "size"], { seconds: 0.5, seeds: [`${"A".repeat(24)}\x40\x1aUUUU\0\0`] });
  const { places: stops } = await find("stop_itself", ["input", "size"], { seconds: 1 });
  expect(stops).toEqual([expect.objectContaining({ stopped: "it stops itself", isUnfinished: false })]);
}, TIME);

/** What the function does with the inputs that stop it, from a small one that it takes. The compiler can repeat a write in many places. */
async function findLong(name: string, seed: string) {
  const { places } = await find(name, ["input", "size"], { program: long, seconds: 3, seeds: [seed] });
  return [...new Set(places.map(({ stopped }) => stopped))];
}

emulatorTest("it finds the end of a buffer that only a long text goes over", async () => {
  expect(await findLong("copy_name", "joe")).toEqual([expect.stringMatching(/^it writes \w+ \(malloc\), right after the 1024 bytes that malloc gave$/)]);
  expect(await findLong("read_escapes", "<%20>")).toEqual([expect.stringMatching(/^it writes \w+ \(malloc\), right after the 64 bytes that malloc gave$/)]);
}, TIME);

emulatorTest("it changes a number of a text as a whole", async () => {
  expect(await findLong("read_size", "size=12\n")).toEqual([expect.stringMatching(/^it writes \w+ \(malloc\), 65535 bytes after the 0 bytes that malloc gave$/)]);
}, TIME);

emulatorTest("it works out numbers that the program compares after a xor or a sum", async () => {
  expect(await findLong("read_hidden", "abcdefgh")).toEqual([expect.stringMatching(/^it reads argument 1\+0x\w+, and argument 1 has \d+ bytes$/)]);
}, TIME);

for (const jump of ["ja", "jle"]) {
  emulatorTest(`it works out a small range before ${jump}`, async () => {
    expect(await findLong(`range_${jump}`, "abcdefgh")).toEqual([expect.stringMatching(/^it reads argument 1\+0x\w+, and argument 1 has \d+ bytes$/)]);
  }, TIME);
}

emulatorTest("memory that the program only read stays good after a free", async () => {
  expect(await emulate("only_read", read(["4096"], parseArgument))).toMatchObject({ stopped: "it returned", result: "0" });
});

test("the inputs that say what runs next, and those that write, go before the ones that read", () => {
  expect(["read", "import", "division", "write", "execute"].sort((a, b) => dangerOf(a) - dangerOf(b))).toEqual(["execute", "write", "import", "read", "division"]);
});
