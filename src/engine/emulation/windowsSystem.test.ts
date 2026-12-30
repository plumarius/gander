import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { startEmulator } from "../../emulator/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { analyzeImage, type OpenImage } from "../openImage.ts";
import { parseArgument } from "./argument.ts";
import { Emulation } from "./emulation.ts";
import { EmulationSession } from "./emulationSession.ts";
import { listLibraries } from "./listsOfLibc.ts";
import { parseResult } from "./givenResult.ts";
import { placeFiles } from "./placeFiles.ts";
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

/** Built from system.c. It uses links/Log.dll. */
const path = join(FIXTURES, "system.dll");
const open = await read(path);
const found = await ProgramFiles.open(path, open, [join(FIXTURES, "links")], read);
if ("problem" in found) throw new Error(found.problem);
const { files } = found;

/** The result as a number, or why the function stopped, and what it changed in its arguments. */
async function emulate(name: string, texts: readonly string[] = [], given: readonly string[] = []) {
  const start = open.names.find(name)[0]!;
  const results = new Map(given.map((text) => {
    const result = parseResult(open, text, files);
    if ("problem" in result) throw new Error(result.problem);
    return [result.name, result.value];
  }));
  const emulation = await Emulation.start(open, start, texts.map((text) => parseArgument(text, open.names) as Exclude<ReturnType<typeof parseArgument>, { problem: string }>), { files, results });
  if ("problem" in emulation) throw new Error(emulation.problem);
  await emulation.run(20);
  const { stopped, result, output, where } = await describeEmulation(open, start, emulation);
  const memory = await Promise.all(emulation.memory.map(async ({ at, bytes }) => Buffer.from((await emulation.target.read(at, bytes.length))!)));
  emulation.target.close();
  return { result: stopped === "it returned" ? Number(result) : stopped, output, where, memory };
}
const resultOf = async (...given: Parameters<typeof emulate>) => (await emulate(...given)).result;

const bytesOf = (text: string, encoding: BufferEncoding) => `bytes:${Buffer.from(`${text}\0`, encoding).toString("hex")}`;

emulatorTest("a program finds its libraries, the ones that it uses, and the ones of the system", async () => {
  expect(await resultOf("libraries")).toBe(0b1111111);
  // On the screen too, where there is only the path.
  const run = await EmulationSession.start(open, path, open.names.find("has_name")[0]!, "text:system.dll", []);
  if ("problem" in run) throw new Error(run.problem);
  expect(await run.run.resume({ kind: "run" })).toMatchObject({ result: expect.stringContaining("1") });
  await run.run.stop();
  expect(await resultOf("use_library")).toBe("b".charCodeAt(0));
});

test("Windows loads the C library with the names of its parts, and a delayed library only later", async () => {
  const library = await read(join(FIXTURES, "library.dll"));
  const statesOf = async (libraries: readonly string[]) => {
    const files = await placeFiles([{ open: { ...library, image: { ...library.image, libraries } }, name: "library.dll" }]);
    return Object.fromEntries(listLibraries(files).map(({ name, numbers }) => [name, numbers[0]]));
  };
  expect(await statesOf(library.image.libraries)).toMatchObject({ "log.dll": 1n, "late.dll": 2n, "ucrtbase.dll": 2n });
  expect(await statesOf(["api-ms-win-crt-runtime-l1-1-0.dll"])).toMatchObject({ "ucrtbase.dll": 1n });
});

emulatorTest("a program finds functions by their name or number, also ours and through another library", async () => {
  expect(await resultOf("functions")).toBe(0b11111);
});

emulatorTest("a function that nobody has stops the program only when it calls it, with its name", async () => {
  const { result, where } = await emulate("use_new_function");
  expect(result).toBe("it calls the import SetNewThing");
  expect(where).toMatch(/^use_new_function\+0x/);
  expect(await resultOf("use_new_function", [], ["SetNewThing=7"])).toBe(8);
  // An address near the ones of these functions is of none of them.
  for (const at of ["0x7f4041414141", "0x7f4000004000", "0x7f4000000008"]) expect(await resultOf("call", [at])).toBe(`it jumps to ${at}, which has no code`);
});

emulatorTest("a call that our function cannot answer is one to an import, and the user can give its result", async () => {
  const { result, where } = await emulate("load_unknown");
  expect(result).toBe("it calls the import LoadLibraryA");
  expect(where).toMatch(/^load_unknown\+0x/);
  expect(await resultOf("load_unknown", [], ["LoadLibraryA=5"])).toBe(6);
  expect(await resultOf("other_page")).toBe("it calls the import MultiByteToWideChar");
});

emulatorTest("a program keeps values for its thread, and prepares something only once", async () => {
  expect(await resultOf("thread_variables")).toBe(1123_3_1);
  expect(await resultOf("only_once")).toBe(1121);
});

emulatorTest("a program has no environment, a path and a terminal", async () => {
  expect(await resultOf("environment")).toBe(203); // ERROR_ENVVAR_NOT_FOUND
  const path = "C:\\Windows\\System32\\KERNEL32.dll";
  const { result, memory } = await emulate("path_of", ["zeros:64", "64"]);
  expect([result, memory[0]!.toString("latin1").replace(/\0+$/, "")]).toEqual([path.length, path]);
  const short = await emulate("path_of", ["zeros:8", "8"]);
  expect([short.result, short.memory[0]!.toString("latin1")]).toEqual([8, "C:\\Wind\0"]);
  expect(await emulate("write_text")).toMatchObject({ result: 6, output: "hello\n" });
  expect(await resultOf("write_nothing")).toBe(998); // ERROR_NOACCESS
});

emulatorTest("texts of UTF-8 and UTF-16 become the other, and the bad ones are as in a browser", async () => {
  const text = "a\u00e9\u20ac\ud83d\ude00z";
  const wide = await emulate("to_wide", [bytesOf(text, "utf8"), "zeros:14", "7"]);
  expect([wide.result, wide.memory[1]!.toString("utf16le")]).toEqual([7, `${text}\0`]);
  const bytes = await emulate("to_bytes", [bytesOf(text, "utf16le"), "zeros:12", "12"]);
  expect([bytes.result, bytes.memory[1]!.toString("utf8")]).toEqual([12, `${text}\0`]);
  expect(await resultOf("to_wide", [bytesOf(text, "utf8"), "0", "0"])).toBe(7);
  expect(await resultOf("to_wide", [bytesOf(text, "utf8"), "zeros:12", "6"])).toBe(0);
  // The WHATWG rules, which Windows follows too, say how many U+FFFD each bad sequence gives.
  for (const bad of ["61ff62", "c3", "e282", "e28261", "f09f98", "c0af", "eda080", "f4908080", "80", "e0809f"]) {
    const expected = new TextDecoder("utf-8", { ignoreBOM: true }).decode(Buffer.from(bad, "hex"));
    const { memory } = await emulate("to_wide", [`bytes:${bad}00`, "zeros:32", "16"]);
    expect([bad, memory[1]!.toString("utf16le").replace(/\0+$/, "")]).toEqual([bad, expected]);
  }
  expect(await resultOf("is_text", ["text:good"])).toBe(1);
  expect(await resultOf("is_text", ["bytes:61ff00"])).toBe(0xffff_ffff - 1112); // -ERROR_NO_UNICODE_TRANSLATION
});

emulatorTest("a program hears what kind each letter is, and gets the large ones", async () => {
  const { memory } = await emulate("kinds", [bytesOf("aF7 _\n\u00e9", "utf16le"), "zeros:16"]);
  const kinds = memory[1]!;
  // C1_ALPHA is 0x100, C1_XDIGIT 0x80, C1_BLANK 0x40, C1_CNTRL 0x20, C1_PUNCT 0x10, C1_SPACE 8, C1_DIGIT 4, C1_LOWER 2 and C1_UPPER 1. C1_DEFINED is 0x200
  expect(Array.from({ length: 8 }, (_, i) => kinds.readUInt16LE(i * 2))).toEqual([0x382, 0x381, 0x284, 0x248, 0x210, 0x228, 0x302, 0x220]);
  const upper = await emulate("upper", [bytesOf("a\u00e9Z1", "utf16le"), "zeros:10", "5"]);
  expect(upper.memory[1]!.toString("utf16le")).toBe("A\u00c9Z1\0");
});
