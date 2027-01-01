import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { startEmulator } from "../../emulator/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { address } from "../../shared/index.ts";
import { analyzeImage } from "../openImage.ts";
import { parseArgument, splitArguments } from "./argument.ts";
import { Emulation } from "./emulation.ts";
import { integerOf } from "../run/integers.ts";
import { describeEmulation } from "./report.ts";
import { parseSetting } from "./setting.ts";

// Built from emulate.c.
const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf/emulate.so")).bytes();
const loaded = loadImage(bytes);
if (loaded.kind !== "loaded") throw new Error(loaded.reason);
const open = analyzeImage(await openDecoder(), loaded.image, await readDebugInfo(loaded.image, bytes), bytes);

const channel = startEmulator();
const isBuilt = !("problem" in channel);
if (isBuilt) channel.close();
/** The emulator is a program in Rust, which is not needed for the rest of gander. */
const emulatorTest = test.skipIf(!isBuilt);

async function start(name: string, texts: readonly string[], results: Record<string, bigint> = {}, settingTexts: readonly string[] = []) {
  const given = texts.map((text) => {
    const argument = parseArgument(text, open.names);
    if ("problem" in argument) throw new Error(argument.problem);
    return argument;
  });
  const settings = settingTexts.map((text) => {
    const setting = parseSetting(open, text);
    if ("problem" in setting) throw new Error(setting.problem);
    return setting;
  });
  return Emulation.start(open, open.names.find(name)[0]!, given, { results: new Map(Object.entries(results)), settings });
}

/** What a function did, without how many instructions it ran. */
async function emulate(name: string, texts: readonly string[], { results = {}, settings = [], seconds = 20 }: { results?: Record<string, bigint>; settings?: string[]; seconds?: number } = {}) {
  const emulation = await start(name, texts, results, settings);
  if ("problem" in emulation) return emulation.problem;
  await emulation.run(seconds);
  const { stopped, where, result, changes } = await describeEmulation(open, open.names.find(name)[0]!, emulation);
  emulation.target.close();
  return [`stopped: ${stopped}`, ...(where === null ? [] : [`at: ${where}`]), ...(result === null ? [] : [`result: ${result}`]), ...changes.map(({ what, value }) => `${what}: ${value}`)];
}

emulatorTest("a function gets its arguments and gives its result", async () => {
  expect(await emulate("mix", ["1.5", "2.0", "-3"])).toEqual(["stopped: it returned", "result: 0"]);
  expect(await emulate("sum", ["1", "2", "3", "4", "5", "6", "7", "8"])).toEqual(["stopped: it returned", "result: 204"]);
  expect(await emulate("upper", ["text:hello World"])).toEqual(["stopped: it returned", 'text: "HELLO WORLD"']);
  expect(await emulate("read_it", ["last"])).toEqual(["stopped: it returned", "result: 0"]);
  expect(await emulate("sum", ["1"])).toBe("it needs 8 arguments: a, b, c, d, e, f, g, h");
  expect(await emulate("divide", ["1.5", "2"])).toBe("the argument 1 cannot have a fraction");
});

emulatorTest("a result in several registers has all its parts, or gander says that it cannot tell", async () => {
  expect(await emulate("both", ["4"])).toEqual(["stopped: it returned", "result: rax: 0x4, rdx: 0x5"]);
  for (const name of ["point", "complex_of"]) expect(await emulate(name, ["1.5"])).toEqual(["stopped: it returned", "result: (gander cannot tell the value of this type)"]);
});

emulatorTest("the functions of libc do the same as the real ones", async () => {
  // The bytes are what the same code gives on a Mac.
  const real = "0d040408010d01ff00ff0501040000006f6f6e652074776f207468652d2d2d006f6f666f75720021";
  const effects = await emulate("use_libc", ["zeros:56"]);
  expect(effects).toEqual(["stopped: it returned", `out: ${real.slice(0, 64)}`, "out+0x20: 0x210072756f666f6f"]);
});

emulatorTest("a write after an argument stops the function at the first byte", async () => {
  // `use_libc` writes 40 bytes.
  for (const size of [39, 38, 32, 16]) expect((await emulate("use_libc", [`zeros:${size}`]))[0]).toMatch(new RegExp(`^stopped: \\w+ writes argument 1\\+0x${size.toString(16)}, and argument 1 has ${size} bytes$`));
  expect((await emulate("use_libc", ["zeros:40"]))[0]).toBe("stopped: it returned");
});

emulatorTest("a function that uses memory in a wrong way stops there", async () => {
  expect(await emulate("read_it", ["0"])).toEqual(["stopped: it reads 0x0, and it cannot", expect.stringMatching(/^at: read_it/)]);
  expect(await emulate("fill", ["16"])).toEqual(["stopped: it returned", "result: 3", "last: 3"]);
  expect((await emulate("fill", ["17"]))[0]).toMatch(/^stopped: it writes 0x\w+ \(malloc\), right after the 16 bytes that malloc gave$/);
  expect((await emulate("use_freed", []))[0]).toMatch(/^stopped: it reads 0x\w+ \(malloc\), in 16 bytes that are free already$/);
  expect((await emulate("free_twice", []))[0]).toMatch(/^stopped: free gets 0x\w+ \(malloc\), which is free already$/);
  expect((await emulate("constant", []))[0]).toBe('stopped: strcpy writes "constant", and it cannot');
  expect((await emulate("divide", ["1", "0"]))[0]).toMatch(/^stopped: it divides by zero/);
});

emulatorTest("a write after memory of malloc stops the function, also when it is one byte", async () => {
  expect(await emulate("clear", ["5", "5", "1"])).toEqual(["stopped: it returned"]);
  expect(await emulate("clear", ["5", "5", "0"])).toEqual(["stopped: it returned"]);
  expect(await emulate("clear", ["5", "6", "1"])).toEqual([expect.stringMatching(/^stopped: \w+ writes 0x7f8\w+5 \(malloc\), right after the 5 bytes that malloc gave$/), expect.stringMatching(/^at: clear/)]);
  expect(await emulate("clear", ["5", "6", "0"])).toEqual([expect.stringMatching(/right after the 5 bytes that malloc gave$/), expect.stringMatching(/^at: clear/)]);
});

emulatorTest("the user can give the variables of the file a value", async () => {
  // They are not changes that the function made.
  expect(await emulate("read_it", ["last"], { settings: ["last=-7"] })).toEqual(["stopped: it returned", "result: -7"]);
  expect(await emulate("follow", [], { settings: ["where=last", "last=bytes:0201"] })).toEqual(["stopped: it returned", "result: 258"]);
  expect(await emulate("follow", [], { settings: ["last=zeros:1000000"] })).toMatch(/^1000000 bytes do not fit at 0x/);
  const problemOf = (text: string) => parseSetting(open, text);
  expect(problemOf("last=4294967296")).toEqual({ problem: "4294967296 does not fit in last" });
  expect(problemOf("follow=1")).toEqual({ problem: "the file does not say that follow is a whole number. Give its bytes, such as follow=bytes:0300" });
  expect(problemOf("nothing=1")).toEqual({ problem: "there is nothing at nothing" });
});

emulatorTest("an import that gander does not know stops the function, unless the user gives its result", async () => {
  expect(await emulate("process", [])).toEqual(["stopped: getppid calls getppid(0x0, 0x0, 0x0) of the system", expect.stringMatching(/^at: process\+/)]);
  expect(await emulate("process", [], { results: { getppid: 41n } })).toEqual(["stopped: it returned", "result: 42", "last: 42"]);
});

emulatorTest("a function that never ends stops when the time ends", async () => {
  expect((await emulate("spin", [], { seconds: 0.1 }))[0]).toBe("stopped: it was stopped while it ran");
  expect((await emulate("spin_malloc", [], { seconds: 0.1 }))[0]).toBe("stopped: it was stopped while it ran");
});

emulatorTest("going back gives the same states, also the ones before malloc and free", async () => {
  const emulation = await start("fill", ["5"]);
  if ("problem" in emulation) throw new Error(emulation.problem);
  const stateOf = async () => {
    const memory = await Promise.all(emulation.writable.map(({ at, bytes }) => emulation.target.read(at, bytes.length)));
    return [...(await emulation.target.registers()).values(), ...memory.map((bytes) => bytes!)].map((bytes) => bytes.toHex()).join();
  };
  const stop = () => emulation.stop.kind; // it changes in each step
  const states = [await stateOf()];
  while (stop() === "step") {
    await emulation.step();
    states[emulation.steps] = await stateOf();
  }
  expect(stop()).toBe("returned");
  expect(states.length).toBeGreaterThan(30);
  for (const round of [1, 2]) {
    for (let i = emulation.steps - 1; i >= 0; i--) {
      await emulation.stepBack();
      expect(await stateOf()).toBe(states[i]!);
    }
    if (round === 1) while (stop() === "step") await emulation.step();
  }
  emulation.target.close();
});

emulatorTest("a step over a call waits for that call, and not for one inside it", async () => {
  const emulation = await start("depth", ["3"]);
  if ("problem" in emulation) throw new Error(emulation.problem);
  let steps: number;
  do {
    steps = emulation.steps;
    await emulation.stepOver();
  } while (emulation.steps === steps + 1);
  // The first call was more than one instruction.
  expect(integerOf((await emulation.target.registers()).get("rax")!)).toBe(2n);
  emulation.target.close();
});

test("arguments are separated by spaces that are not in quotes", () => {
  expect(splitArguments(' 5 "a b"  text:"c d"e "')).toEqual(["5", "text:a b", "text:c de", "text:"]);
  expect(splitArguments('{u32:5 "a b" {1 2}} 6 {7')).toEqual(['{u32:5 "a b" {1 2}}', "6", "{7"]);
});

emulatorTest("a breakpoint stops the function each time, also inside a step over", async () => {
  const letters = await start("upper", ["text:abc"]);
  if ("problem" in letters) throw new Error(letters.problem);
  const inLoop = address(open.names.find("upper")[0]! + 0x2bn);
  await letters.setBreakpoint(inLoop, true);
  await letters.run(20);
  const steps = [letters.steps];
  await letters.runTo(inLoop); // the breakpoint stays after it
  steps.push(letters.steps);
  await letters.run(20);
  expect(letters.stop.kind).toBe("breakpoint");
  expect(letters.steps - steps[1]!).toBe(steps[1]! - steps[0]!);
  await letters.setBreakpoint(inLoop, false);
  await letters.run(20);
  expect(letters.stop.kind).toBe("returned");
  letters.target.close();

  const first = open.names.find("depth")[0]!;
  const nested = await start("depth", ["2"]);
  if ("problem" in nested) throw new Error(nested.problem);
  await nested.setBreakpoint(first, true);
  while (nested.stop.kind === "step") await nested.stepOver();
  expect(nested.stop.kind).toBe("breakpoint");
  nested.target.close();
});

emulatorTest("an instruction that cannot run changes nothing, and going back gives the one before it", async () => {
  const emulation = await start("read_it", ["0"]);
  if ("problem" in emulation) throw new Error(emulation.problem);
  const place = async () => (await emulation.target.registers()).get("rip")!.toHex();
  await emulation.run(20);
  const [steps, bad] = [emulation.steps, await place()];
  await emulation.step();
  expect([emulation.steps, await place()]).toEqual([steps, bad]);
  await emulation.stepBack();
  expect(await place()).not.toBe(bad);
  emulation.target.close();
});
