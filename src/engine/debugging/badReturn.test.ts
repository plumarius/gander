import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { RETURNS } from "../../debugger/testServer.ts";
import { address } from "../../shared/index.ts";
import { LibraryStore } from "./libraryStore.ts";
import { qemuProgram } from "./qemuServer.ts";
import { runProgram } from "./runProgram.ts";
import { openProgram } from "./testProgram.ts";
import type { WatchQuestion } from "./watches.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));

async function run(words: string, writes: readonly WatchQuestion[] = []) {
  const open = await openProgram(RETURNS);
  const stops = await runProgram(open, RETURNS, await qemuProgram(open.image, RETURNS, [], { words, record: null }), async () => null, new LibraryStore(folder), { places: [], writes, condition: null, reads: [], stops: 1000, seconds: 40 }, () => {});
  if ("problem" in stops) throw new Error(stops.problem);
  return stops;
}

test.skipIf(!(await hasImage()))("a return address that something wrote over has its place, and a stop there shows what did it", async () => {
  const [crash] = await run("");
  expect(crash!.stopped).toBe("SIGSEGV at 0x4141414141414141, outside of any file");
  const [note] = crash!.notes;
  expect(note).toStartWith("a function returned to 0x4141414141414141, because something wrote over its return address at 0x");
  const [, at] = /--at write:(0x[0-9a-f]+):8 /.exec(note!)!;
  const writes = (await run("", [{ name: at!, at: address(BigInt(at!)), size: 8 }])).filter(({ written }) => written !== null);
  expect(writes.at(-1)!.calls.slice(0, 2).map(({ where }) => where)).toEqual([expect.stringMatching(/^copy\+/), expect.stringMatching(/^parse\+/)]);

  // A call to a bad address keeps the calls, so it needs no note.
  const [called] = await run("x");
  expect(called).toMatchObject({ stopped: "SIGSEGV at 0x123456, outside of any file", notes: [] });
  expect(called!.calls[1]!.where).toStartWith("call+");
}, 180_000);
