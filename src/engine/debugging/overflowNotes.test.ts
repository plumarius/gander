import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { OVERFLOWS } from "../../debugger/testServer.ts";
import { address } from "../../shared/index.ts";
import { LibraryStore } from "./libraryStore.ts";
import { qemuProgram } from "./qemuServer.ts";
import { runProgram } from "./runProgram.ts";
import { openProgram } from "./testProgram.ts";
import type { WatchQuestion } from "./watches.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));
const open = await openProgram(OVERFLOWS);

async function run(words: string, writes: readonly WatchQuestion[] = [], stops = 1000) {
  const all = await runProgram(open, OVERFLOWS, await qemuProgram(open.image, OVERFLOWS, [], { words, record: null }), async () => null, new LibraryStore(folder), { places: [], writes, condition: null, reads: [], stops, seconds: 40 }, () => {});
  if ("problem" in all) throw new Error(all.problem);
  return all;
}

test.skipIf(!(await hasImage()))("an index that is too large says which table it is of, and the first write after its end", async () => {
  const [table] = open.names.find("table");
  const end = address(table! + 64n);
  const [note, ...others] = (await run(""))[0]!.notes;
  expect(others).toEqual([]);
  expect(note).toMatch(new RegExp(`^it writes at table plus an index, and got 0x[0-9a-f]+ bytes after its end, 0x${end.toString(16)}\\. --at write:0x${end.toString(16)}:1 stops`));
  const [first] = await run("", [{ name: "end", at: end, size: 1 }], 1);
  expect(first!.calls[0]!.where).toStartWith("fill+");

  // With one jump there, nothing writes at the end.
  expect((await run("a b c"))[0]!.notes).toEqual([`it writes at table plus an index, and got 0x3fffffc0 bytes after its end, 0x${end.toString(16)}`]);
  // A null pointer with an index is of no table.
  expect((await run("a b"))[0]).toMatchObject({ stopped: "SIGSEGV at 0x14", notes: [] });
}, 180_000);

test.skipIf(!(await hasImage()))("a canary that something wrote over has its place, and a stop there shows what did it", async () => {
  const [note] = (await run("a"))[0]!.notes;
  const [, at] = /^something wrote past a variable in the stack of parse, over its canary at (0x[0-9a-f]+)\. /.exec(note!)!;
  const writes = (await run("a", [{ name: at!, at: address(BigInt(at!)), size: 8 }])).filter(({ written }) => written !== null);
  expect(writes.at(-1)!.calls.slice(0, 2).map(({ where }) => where)).toEqual([expect.stringMatching(/^copy\+/), expect.stringMatching(/^parse\+/)]);
}, 180_000);
