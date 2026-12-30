import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { startEmulator } from "../../emulator/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { analyzeImage } from "../openImage.ts";
import { parseArgument } from "./argument.ts";
import { Emulation, type EmulationOptions } from "./emulation.ts";
import { describeEmulation } from "./report.ts";

// Built from outside.c.
const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf/outside")).bytes();
const loaded = loadImage(bytes);
if (loaded.kind !== "loaded") throw new Error(loaded.reason);
const open = analyzeImage(await openDecoder(), loaded.image, await readDebugInfo(loaded.image, bytes), bytes);

const channel = startEmulator();
const isBuilt = !("problem" in channel);
if (isBuilt) channel.close();
const emulatorTest = test.skipIf(!isBuilt);

async function start(name: string, texts: readonly string[], options: EmulationOptions = {}): Promise<Emulation> {
  const given = texts.map((text) => {
    const argument = parseArgument(text, open.names);
    if ("problem" in argument) throw new Error(argument.problem);
    return argument;
  });
  const emulation = await Emulation.start(open, open.names.find(name)[0]!, given, options);
  if ("problem" in emulation) throw new Error(emulation.problem);
  return emulation;
}

const describe = (name: string, emulation: Emulation) => describeEmulation(open, open.names.find(name)[0]!, emulation);

async function emulate(name: string, texts: readonly string[], options?: EmulationOptions) {
  const emulation = await start(name, texts, options);
  await emulation.run(20);
  const { instructions: _, constructors: _none, ...report } = await describe(name, emulation);
  emulation.target.close();
  return report;
}

const results = (values: Record<string, bigint>) => ({ results: new Map(Object.entries(values)) });
const returned = { stopped: "it returned", where: null, output: null, changes: [], notes: [] };

emulatorTest("the functions of libc run, and what the program prints is in the report", async () => {
  expect(loaded.image.copies.map(({ name }) => name)).toEqual(["stdout"]);
  expect(await emulate("hello", ["text:bob", "3"])).toEqual({ ...returned, output: "hello bob\n3 0.38", result: "6" });
  expect(await emulate("sorted", ["bytes:030000000100000002000000", "3"])).toEqual({ ...returned, result: "1", changes: [{ what: "numbers", value: "010000000200000003000000" }] });
});

emulatorTest("a function of libc that stops says who called it", async () => {
  expect(await emulate("read_null", [])).toMatchObject({ stopped: "snprintf writes 0x0, and it cannot" });
  expect(await emulate("copy", ["text:hello"])).toMatchObject({ stopped: "it returned" });
  expect(await emulate("copy", ["text:hello world"])).toMatchObject({ stopped: "__strcpy_chk calls the import __chk_fail", where: expect.stringMatching(/^copy\+/) });
  // The program runs again inside of `qsort`.
  expect(await emulate("sort_that_fails", ["zeros:8"])).toMatchObject({ stopped: "strlen reads 0x0, and it cannot", where: expect.stringMatching(/^fails\+/) });
});

emulatorTest("longjmp goes back to setjmp, and without one the function stops at its call", async () => {
  expect(await emulate("first_letter_or_error", ["text:"])).toMatchObject({ stopped: "it returned", result: "-3" });
  expect(await emulate("first_letter", ["text:"])).toMatchObject({ stopped: "it calls the import siglongjmp", where: expect.stringMatching(/^first_letter\+/) });
});

emulatorTest("a step over longjmp, or over a function that leaves with it, stops where setjmp returns again", async () => {
  for (const step of ["step", "stepOver"] as const) {
    const emulation = await start("first_letter_or_error", ["text:"]);
    const seen: string[] = [];
    while (emulation.stop.kind !== "returned") {
      const registers = await emulation.registers();
      seen.push(`${registers.get("rip")!.toHex()} ${registers.get("rax")!.toHex()}`);
      expect(await emulation.runningCall()).toBeNull();
      await emulation[step]();
    }
    const twice = Map.groupBy(seen, (each) => each.split(" ")[0]).values().find((same) => same.length === 2);
    expect(twice?.map((each) => each.split(" ")[1])).toEqual(["0000000000000000", "0300000000000000"]); // what sigsetjmp gives
    emulation.target.close();
  }
});

emulatorTest("a system call stops the function, unless the user gives its result", async () => {
  expect(await emulate("read_file", ["text:notes"])).toMatchObject({ stopped: 'open calls open("notes", 0x8000, 0x0) of the system', where: expect.stringMatching(/^read_file\+/) });
  expect(await emulate("read_file", ["text:notes"], results({ open: -1n }))).toMatchObject({ stopped: "error calls the import exit", output: "program: notes: No such file or directory\n" });
  expect(await emulate("next_pid", [], results({ getpid: 7n }))).toEqual({ ...returned, result: "8" });
  expect(await emulate("next_pid", [], results({ pid: 5n }))).toEqual({ ...returned, result: "6" }); // a function of the file
});

emulatorTest("the function reads the input that the user gives", async () => {
  expect(await emulate("line_size", [])).toMatchObject({ stopped: expect.stringMatching(/^fgets calls read\(0x0, .+\) of the system$/) });
  expect(await emulate("line_size", [], { input: Buffer.from("gander\nmore\n") })).toEqual({ ...returned, result: "7" });
  expect(await emulate("line_size", [], { input: new Uint8Array() })).toEqual({ ...returned, result: "-1" });
  expect(await emulate("read_file", ["text:notes"], { input: Buffer.from("a file"), ...results({ open: 0n }) })).toEqual({ ...returned, result: "6" }); // the file is stdin
});

emulatorTest("a call to libc is one step, also when it goes back", async () => {
  const emulation = await start("hello", ["text:bob", "3"]);
  const seen: string[] = [];
  const see = async () => `${(await describe("hello", emulation)).where} ${new TextDecoder().decode(await emulation.target.emulator.output())}`;
  while (emulation.stop.kind !== "returned") {
    seen.push(await see());
    expect(await emulation.runningCall()).toBeNull();
    await emulation.step();
  }
  expect(seen.length).toBeLessThan(40);
  expect(seen.at(-1)).toEndWith("hello bob\n3 0.38");
  while (seen.length > 0) {
    await emulation.stepBack();
    expect(await see()).toBe(seen.pop()!);
  }
  await emulation.run(20);
  expect(new TextDecoder().decode(await emulation.target.emulator.output())).toBe("hello bob\n3 0.38");
  emulation.target.close();
});
