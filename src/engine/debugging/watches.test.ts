import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { QemuProgram } from "../../debugger/index.ts";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { CRASH, serverCommand, STORES, WRITES } from "../../debugger/testServer.ts";
import { hex } from "../../shared/index.ts";
import { type Condition, parseCondition } from "./condition.ts";
import { LibraryStore } from "./libraryStore.ts";
import { qemuProgram } from "./qemuServer.ts";
import { runProgram } from "./runProgram.ts";
import { NO_FILE, openProgram, stopAt } from "./testProgram.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));

// A recording has the words of one process. This needs the real QEMU, which `gander run` builds the first time.
const hasQemu = await hasImage();

/** What each write did to a variable, and how the program ended. On a busy computer, the threads need more than a minute. */
async function writesTo(name: string, size: number, server: string | QemuProgram, condition: Condition | null = null, path = WRITES) {
  const open = await openProgram(path);
  const stops = await runProgram(open, path, server, async () => null, new LibraryStore(folder), { stopAt: stopAt(open, path, `write:${name}:${size}`), condition, reads: [], stops: 300, seconds: 170 }, () => {});
  if ("problem" in stops) throw new Error(stops.problem);
  return { stops, writes: stops.flatMap(({ written }) => (written ? [[written.before!, written.after!] as const] : [])), last: stops.at(-1)! };
}

const inQemu = async (kind: string) => qemuProgram((await openProgram(WRITES)).image, WRITES, [], { words: kind });
const NEVER = parseCondition("rsp==0", NO_FILE) as Condition;
const numbers = (writes: readonly (readonly Uint8Array[])[]) => writes.map((both) => both.map((bytes) => Number(Buffer.from(bytes).readBigUInt64LE())));
const texts = (writes: readonly (readonly Uint8Array[])[]) => writes.map(([, after]) => Buffer.from(after!).toString("latin1").replace(/\0+$/, ""));

test.skipIf(!hasQemu)("run stops at each write to a variable, also in the child, and when the number stays the same", async () => {
  const { stops, writes, last } = await writesTo("counter", 8, await inQemu("o"));
  expect(numbers(writes)).toEqual([[0, 1], [1, 1], [1, 3], [1, 2]]);
  expect(new Set(stops.map(({ process }) => process)).size).toBe(2);
  expect(stops[0]!.stopped).toBe("it writes counter");
  expect(last).toMatchObject({ stopped: "it ended with 0", notes: [] });
}, 180_000);

test.skipIf(!hasQemu)("a write of 16 bytes, one that repeats, and one of the system are writes too", async () => {
  const { stops, writes } = await writesTo("name", 16, await inQemu("n"));
  expect(texts(writes)).toEqual(["hello, world 12", "aello, world 12", "abllo, world 12", "abllxyzworld 12"]);
  expect(stops.map(({ stopped }) => stopped)).toContain("the call read of the system wrote name");
}, 180_000);

test.skipIf(!hasQemu)("a write is one of all the memory of --at that it touches, and the last one gives it its name", async () => {
  const open = await openProgram(WRITES);
  const counter = open.names.find("counter")[0]!;
  const run = async (kind: string, ...texts: string[]) => {
    const stops = await runProgram(open, WRITES, await inQemu(kind), async () => null, new LibraryStore(folder), { stopAt: stopAt(open, WRITES, ...texts), condition: null, reads: [], stops: 300, seconds: 170 }, () => {});
    if ("problem" in stops) throw new Error(stops.problem);
    return { names: new Set(stops.flatMap(({ written }) => (written ? [written.name] : []))), notes: stops.at(-1)!.notes };
  };
  const [same, inside, call] = await Promise.all([
    run("o", `write:${hex(counter)}:8`, "write:counter:8", "write:name:16"),
    run("o", "write:counter+4:4", "write:counter:8"),
    run("n", "write:name+12:4", "write:name:4", "write:name+4:1", "write:name+5:1", "write:counter:8"), // one instruction writes to the first four, and one call to two
  ]);
  expect(same).toEqual({ names: new Set(["counter"]), notes: ["it did not write to name"] });
  expect(inside.names).toEqual(new Set(["counter"]));
  expect(call.notes).toEqual(["it did not write to counter"]);
}, 180_000);

test.skipIf(!hasQemu)("threads that write at the same moment stop one time for each write, also with signals", async () => {
  const { writes, last } = await writesTo("counter", 8, await inQemu("t"));
  expect(numbers(writes)).toEqual(Array.from({ length: 200 }, (_, number) => [number, number + 1]));
  expect(last.stopped).toBe("it ended with 0");
}, 180_000);

test.skipIf(!hasQemu)("the condition also chooses the writes, and the last stop says what it left out", async () => {
  const [none, never] = await Promise.all([writesTo("counter", 8, await inQemu("t"), NEVER), writesTo("name", 16, await inQemu("o"))]);
  expect(none.last).toMatchObject({ stopped: "it ended with 0", notes: ["--if left out 200 stops at the places of --at"] });
  expect(never.last.notes).toEqual(["it did not write to name"]);
}, 180_000);

test.skipIf(!hasQemu)("the end of the time does not look like a stop that the condition wants", async () => {
  const path = join(CRASH, "../oneline"); // it calls `add` once, and then it runs for ever
  const open = await openProgram(path);
  const run = (...at: string[]) => qemuProgram(open.image, path, []).then((server) => runProgram(open, path, server, async () => null, new LibraryStore(folder), { stopAt: stopAt(open, path, ...at), condition: NEVER, reads: [], stops: 9, seconds: 2 }, () => {}));
  expect(await Promise.all([run("add"), run()])).toMatchObject([[{ stopped: "it was stopped while it ran, and not by --at" }], [{ stopped: "it was stopped while it ran" }]]);
}, 180_000);

test("a processor stops after the write, and gander knows what was there before", async () => {
  const { stops, writes, last } = await writesTo("counter", 8, serverCommand("stores", join(folder, "log"), "env -i gdbserver - ./stores"), null, STORES);
  expect(numbers(writes)).toEqual([[0, 1], [1, 1], [1, 2]]);
  expect(stops[0]!.stopped).toBe("it writes counter");
  expect(last.stopped).toBe("it ended with 0");
});
