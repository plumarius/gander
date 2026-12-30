import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { startEmulator } from "../../emulator/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { analyzeImage } from "../openImage.ts";
import { Emulation } from "./emulation.ts";
import { parseResult } from "./givenResult.ts";

const FILES = join(import.meta.dir, "../../../tests/fixtures/emulation");
const read = async (path: string) => {
  const bytes = await Bun.file(path).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return analyzeImage(await openDecoder(), loaded.image, await readDebugInfo(loaded.image, bytes), bytes);
};
// Built from files.c.
const open = await read(join(FILES, "files"));

const channel = startEmulator();
const isBuilt = !("problem" in channel);
if (isBuilt) channel.close();

test.skipIf(!isBuilt)("going back also takes back what the program did with its files", async () => {
  const emulation = await Emulation.start(open, open.names.find("report")[0]!, [], { disk: new Map([["notes.txt", await Bun.file(join(FILES, "notes.txt")).bytes()]]) });
  if ("problem" in emulation) throw new Error(emulation.problem);
  const { emulator } = emulation.target;
  const end = async () => [emulation.steps, Buffer.from(await emulator.output()).toString(), await emulator.writtenFiles()];
  await emulation.run(20);
  const first = await end();
  expect(first.slice(1)).toEqual([await Bun.file(join(FILES, "files.txt")).text(), [{ path: "out.txt", size: 12 }]]);
  const seen = new Set<string>();
  for (const part of [0.97, 0.8, 0.6, 0.3]) {
    await emulation.goBackTo(Math.floor(Number(first[0]) * part));
    seen.add(JSON.stringify(await emulator.writtenFiles()));
    await emulation.run(20);
    expect(await end()).toEqual(first);
  }
  expect(seen.size).toBeGreaterThan(1); // it was in the middle of its files
  emulation.target.close();
});

test("a program for Windows gets to its files through the calls of Linux, and no other call of Linux has a result there", async () => {
  const windows = await read(join(FILES, "../pe/memory.dll"));
  expect(parseResult(windows, "open=-2")).toEqual({ name: "open", value: -2n });
  expect(parseResult(windows, "getpid=2")).toMatchObject({ problem: expect.stringContaining("there is no function or system call getpid") });
});
