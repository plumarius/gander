import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { startEmulator } from "../../emulator/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { hex } from "../../shared/index.ts";
import { fuzz } from "../fuzzing/fuzz.ts";
import { analyzeImage, type OpenImage } from "../openImage.ts";
import { loadFile } from "../storage/loadFile.ts";
import { parseArgument, parseFuzzArgument } from "./argument.ts";
import { Emulation, type EmulationOptions } from "./emulation.ts";
import { ProgramFiles } from "./programFiles.ts";
import { describeEmulation } from "./report.ts";

const FIXTURES = join(import.meta.dir, "../../../tests/fixtures/pe");
const channel = startEmulator();
const isBuilt = !("problem" in channel);
if (isBuilt) channel.close();
const emulatorTest = test.skipIf(!isBuilt);

async function read(path: string): Promise<OpenImage> {
  const bytes = await Bun.file(path).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind === "unsupported") throw new Error(loaded.reason);
  return analyzeImage(await openDecoder(), loaded.image, await readDebugInfo(loaded.image, bytes), bytes);
}

const open = await read(join(FIXTURES, "emulate.dll")); // built from emulate.c

/** What a function did, without how many instructions it ran. */
async function emulate(name: string, texts: readonly string[] = [], options: EmulationOptions = {}, file = open) {
  const given = texts.map((text) => {
    const argument = parseArgument(text, file.names);
    if ("problem" in argument) throw new Error(argument.problem);
    return argument;
  });
  const start = file.names.find(name)[0]!;
  const emulation = await Emulation.start(file, start, given, options);
  if ("problem" in emulation) throw new Error(emulation.problem);
  await emulation.run(20);
  const { stopped, result, output, changes, constructors } = await describeEmulation(file, start, emulation);
  emulation.target.close();
  return { stopped, result, output, changes: changes.map(({ what, value }) => `${what} = ${value}`), constructors };
}

const RETURNED = { stopped: "it returned", output: null, changes: [], constructors: [] };

emulatorTest("arguments go where Windows puts them, also on the stack", async () => {
  expect(await emulate("sum", ["1", "2", "3", "4", "5", "6"])).toEqual({ ...RETURNED, result: "0x5b" });
  expect(await emulate("order", ["bytes:030000000100000002000000", "3"])).toMatchObject({ stopped: "it returned", changes: ["argument 1 = 010000000200000003000000"] });
});

emulatorTest("the functions of the C library and of the system find the exact byte that is wrong", async () => {
  expect(await emulate("fill", ["16"])).toEqual({ ...RETURNED, result: "0x3" });
  expect((await emulate("fill", ["17"])).stopped).toBe("it writes 0x7f8000000030 (malloc), right after the 16 bytes that malloc gave");
  expect((await emulate("free_twice")).stopped).toBe("HeapFree gets 0x7f8000000020 (malloc), which is free already");
  expect((await emulate("letters", ["bytes:41004200"])).stopped).toBe("wcslen reads argument 1+0x4, and argument 1 has 4 bytes");
  expect((await emulate("is_password", ["text:goose"])).result).toBe("0x1");
});

emulatorTest("printf, rand and strcmp do what they do on Windows", async () => {
  expect((await emulate("show", ["42"])).output).toBe("00042 text 2.50 -5000000000 wide\u20ac\n");
  expect((await emulate("random_number")).result).toBe("0x29"); // the first one of Windows is always 41
  expect((await emulate("compare_texts", ["text:goosa", "text:goose"])).result).toBe("0xffffffff"); // -1, and glibc gives -4
});

emulatorTest("the name of a function says where its arguments go and what its result is", async () => {
  const exports = await read(join(FIXTURES, "exports.dll")); // built from exports.cpp
  expect((await emulate("half", ["3", "2"], {}, exports)).result).toBe("3.5");
  expect((await emulate("check", ["1"], {}, exports)).result).toBe("-2147024809 (0x80070057)");
  expect((await emulate("check", ["0"], {}, exports)).result).toBe("-3");
});

emulatorTest("a large result needs a place, and a vector its address", async () => {
  const path = join(FIXTURES, "shapes.dll"); // built from shapes.cpp
  const bytes = await Bun.file(path).bytes();
  const loaded = await loadFile(path, bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  const symbols = loaded.image.symbols.map((symbol) => (symbol.sourceName === "Shape::next" ? { ...symbol, name: "?next@@YAHT__m128@@@Z" } : symbol));
  const shapes = analyzeImage(await openDecoder(), { ...loaded.image, symbols }, await readDebugInfo(loaded.image, bytes), bytes);
  const shape = "bytes:00000000000000000700000008000000";
  await expect(emulate("Shape::copyTo", [shape, "zeros:8"], {}, shapes)).rejects.toThrow("it needs 3 arguments: this, the place for the result, argument 3");
  expect((await emulate("Shape::copyTo", [shape, "zeros:32", "zeros:8"], {}, shapes)).changes).toEqual(["the place for the result = 0x8", "the place for the result+0x18 = 0x7", "argument 3 = 0x7"]);
  expect((await emulate("Shape::next", [shape], {}, shapes)).result).toBe("10");
});

emulatorTest("what has no room ends as on Windows", async () => {
  expect(await emulate("cut", ["bytes:7a7a7a7a7a", "text:abcdef"])).toEqual({ ...RETURNED, result: "0xffffffff", changes: ['argument 1 = "abcdz"'] });
  expect(await emulate("copy", ["zeros:4", "bytes:6162636465"])).toEqual({ ...RETURNED, result: "0x22" });
  expect(await emulate("move", ["zeros:4", "text:12345678"])).toEqual({ ...RETURNED, result: "0x22" });
  expect((await emulate("in_place")).result).toBe("0x1");
  expect((await emulate("choose_place")).result).toBe("0x1");
  expect((await emulate("error_after_printf")).result).toBe("0x0");
});

emulatorTest("a function with any number of arguments gets a number with a fraction", async () => {
  expect((await emulate("say", ["text:%.1f %d %g", "2.5", "7", "0.25"])).output).toBe("2.5 7 0.25");
});

emulatorTest("a program finds its thread, its variables and the limits of its stack, and its callbacks run first", async () => {
  // 701: the first value of the variable is 5
  expect(await emulate("next")).toEqual({ ...RETURNED, result: "0x2bd", changes: ["thread variables+0x1000 = 0x700000000", "thread variables+0x1008 = 0x1"] });
  expect((await emulate("was_seen")).result).toBe("0xb"); // it got the place of the image, and that the process starts
  expect((await emulate("large_frame", ["9"])).result).toBe("0x7");
});

emulatorTest("a function stops at what only Windows has, and never gets an answer of Linux", async () => {
  expect((await emulate("open_thing")).stopped).toBe("it calls the import OpenThing");
  expect((await emulate("open_thing", [], { results: new Map([["OpenThing", 4n]]) })).result).toBe("0x5");
  expect((await emulate("ask_system")).stopped).toBe("it calls the function 0x18 of the system");
  expect((await emulate("fail_fast")).stopped).toBe("it stops itself");
});

emulatorTest("the libraries of the program are linked, by a number, with another case and through a third one", async () => {
  const path = join(FIXTURES, "library.dll");
  const program = await read(path);
  const files = await ProgramFiles.open(path, program, [join(FIXTURES, "links")], read);
  if ("problem" in files) throw new Error(files.problem);
  // open_log of log.dll is open_it of store.dll, and gives the first letter of "update". write_log adds 40.
  const { changes } = await emulate("update", ["zeros:40", "2.5", "7", "{u64:1 u64:2}", "40", "zeros:40"], { files: files.files }, program);
  expect(changes).toContain("argument 6+0x8 = 0x9d");
  const own = join(FIXTURES, "emulate.dll");
  const withShim = await ProgramFiles.open(own, open, [join(FIXTURES, "links")], read);
  if ("problem" in withShim) throw new Error(withShim.problem);
  expect((await emulate("use_shim", [], { files: withShim.files })).result).toBe("0x1"); // shim.dll leads to HeapAlloc, which is ours
  expect(files.find("STORE.dll:open_it")).toMatchObject({ path: join(FIXTURES, "links/store.dll") });
});

/** Three DLLs with the same code, built from start.cpp. Their constructor and their `DllMain` fill a variable each. */
const [ready, refused, unfinished] = await Promise.all(["start.dll", "start_refused.dll", "start_unfinished.dll"].map((name) => read(join(FIXTURES, name)))) as [OpenImage, OpenImage, OpenImage];
const REFUSED = [expect.stringMatching(/^sub_\w+ \(the start of the DLL\) returned 0, which tells Windows not to load the DLL$/)];
const UNFINISHED = [expect.stringMatching(/^sub_\w+ \(the start of the DLL\) did not finish: it calls the import OpenThing$/)];

emulatorTest("the constructors and the DllMain of a DLL run before its function", async () => {
  expect(await emulate("by_constructor", [], {}, ready)).toEqual({ ...RETURNED, result: "0x2a" });
  expect(await emulate("by_main", [], {}, ready)).toEqual({ ...RETURNED, result: hex(42n * 100n + 7n) });
  expect((await emulate("list_head", [], {}, ready)).result).toBe("0x0"); // the file has other numbers there
});

emulatorTest("an argument that the user did not give is zero, whatever the start left in its place", async () => {
  expect(await emulate("find_key", [], {}, ready)).toEqual({ ...RETURNED, result: "0x0" });
  expect((await emulate("last_two", ["1", "2", "3", "4"], {}, ready)).result).toBe("0x0"); // on the stack
});

emulatorTest("the clock goes on after the start", async () => {
  expect((await emulate("is_later", [], {}, ready)).result).toBe("0x1");
});

emulatorTest("the user can change the code after the start", async () => {
  const at = ready.names.find("by_constructor")[0]!;
  const settings = [{ kind: "bytes" as const, at, bytes: Uint8Array.fromHex("b809000000c3") }]; // mov eax, 9; ret
  expect((await emulate("by_constructor", [], { settings }, ready)).result).toBe("0x9");
});

emulatorTest("rand_s gives other numbers each time, and the same ones in each run", async () => {
  const [first, second] = [await emulate("two_numbers", [], {}, ready), await emulate("two_numbers", [], {}, ready)];
  expect(first).toEqual(second);
  expect(first.result).not.toBe("0x0");
});

emulatorTest("a DLL whose DllMain gives 0 is as if it never ran, and the answer says so", async () => {
  expect(await emulate("by_constructor", [], {}, refused)).toEqual({ ...RETURNED, result: "0x0", constructors: REFUSED });
  expect(await emulate("by_main", [], {}, refused)).toEqual({ ...RETURNED, result: "0x0", constructors: REFUSED });
  expect(await emulate("list_head", [], {}, refused)).toEqual({ ...RETURNED, result: "0x3", constructors: REFUSED });
});

emulatorTest("a start that needs a function that is not here changes nothing, until the user gives its result", async () => {
  expect(await emulate("by_constructor", [], {}, unfinished)).toEqual({ ...RETURNED, result: "0x0", constructors: UNFINISHED });
  expect(await emulate("by_main", [], { results: new Map([["OpenThing", 1n]]) }, unfinished)).toEqual({ ...RETURNED, result: "0x106f" });
  expect(await emulate("by_main", [], { results: new Map([["OpenThing", 0n]]) }, unfinished)).toEqual({ ...RETURNED, result: "0x0", constructors: REFUSED });
});

emulatorTest("a DLL starts after the ones that it uses", async () => {
  const path = join(FIXTURES, "start_user.dll");
  const user = await read(path);
  const files = await ProgramFiles.open(path, user, [], read);
  if ("problem" in files) throw new Error(files.problem);
  expect(await emulate("by_library", [], { files: files.files }, user)).toEqual({ ...RETURNED, result: "0x2b" });
});

emulatorTest("the start does not run before itself, when the user emulates it", async () => {
  const { image } = ready;
  const emulation = await Emulation.start(ready, image.entry!, [{ kind: "address", at: image.mappings[0]!.address }, { kind: "integer", value: 1n }, { kind: "integer", value: 0n }]);
  if ("problem" in emulation) throw new Error(emulation.problem);
  await emulation.run(20);
  const { stopped, result, changes } = await describeEmulation(ready, image.entry!, emulation);
  emulation.target.close();
  expect({ stopped, result }).toEqual({ stopped: "it returned", result: "0x1" });
  expect(changes.map(({ value }) => value)).toContain("0x106f00000007");
});

emulatorTest("the program hears of the features that cpuid says", async () => {
  // Without 11, because the emulator does not make small numbers zero, and without 32 and 39, which are RDTSCP and AVX.
  const known = [2, 3, 6, 8, 9, 10, 12, 13, 14, 23, 36, 37, 38];
  expect((await emulate("features", [], {}, ready)).result).toBe(hex(known.reduce((all, i) => all | (1n << BigInt(i)), 0n)));
});

emulatorTest("the fuzzer sees what the start prepared, and also says when it failed", async () => {
  const find = async (file: OpenImage) => {
    for (const _ of file.functions.discover());
    const given = ["input", "size"].map((text) => parseFuzzArgument(text, file.names) as Exclude<ReturnType<typeof parseFuzzArgument>, { problem: string }>);
    const found = await fuzz(file, file.names.find("find_key")[0]!, given, { seconds: 0.5, jobs: 1, random: 1, seeds: [new TextEncoder().encode("*")] });
    if ("problem" in found) throw new Error(found.problem);
    return { stops: found.places.map(({ stopped }) => stopped), constructors: found.constructors };
  };
  expect(await find(ready)).toEqual({ stops: ["it writes 0x10, and it cannot"], constructors: [] });
  expect(await find(unfinished)).toEqual({ stops: [], constructors: UNFINISHED });
});

emulatorTest("a step over longjmp stops where setjmp returns again, and goes back", async () => {
  const jumps = await read(join(FIXTURES, "jumps.dll"));
  const emulation = await Emulation.start(jumps, jumps.names.find("jump")[0]!, [{ kind: "integer", value: 7n }]);
  if ("problem" in emulation) throw new Error(emulation.problem);
  const see = async () => {
    const registers = await emulation.registers();
    return `${registers.get("rip")!.toHex()} ${registers.get("rax")!.toHex()}`;
  };
  const seen: string[] = [];
  while (emulation.stop.kind !== "returned") {
    seen.push(await see());
    await emulation.step();
  }
  expect(seen).toContainEqual(expect.stringMatching(/ 0700000000000000$/));
  while (seen.length > 0) {
    await emulation.stepBack();
    expect(await see()).toBe(seen.pop()!);
  }
  emulation.target.close();
});
