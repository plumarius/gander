import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type HeapUse, parseStop } from "../../debugger/stop.ts";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { HEAP, serverCommand, STORES } from "../../debugger/testServer.ts";
import { type Condition, parseCondition } from "./condition.ts";
import { LibraryStore } from "./libraryStore.ts";
import { qemuProgram } from "./qemuServer.ts";
import { type ProgramStop, runProgram } from "./runProgram.ts";
import { NO_FILE, openProgram, stopAt } from "./testProgram.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));

// This needs the real QEMU, which `gander run` builds the first time.
const hasQemu = await hasImage();

/** The stops of the program `heap`. `words`: the first letter says what it does. */
async function run(words: string, condition: Condition | null = null, uses: readonly HeapUse[] = ["write"], record: (() => void) | null = null): Promise<ProgramStop[]> {
  const open = await openProgram(HEAP);
  const stops = await runProgram(open, HEAP, await qemuProgram(open.image, HEAP, [], { words, record }), async () => null, new LibraryStore(folder), { stopAt: stopAt(open, HEAP, ...uses.map((use) => `bad-${use}`)), condition, reads: [], stops: 50, seconds: 40 }, () => {});
  if ("problem" in stops) throw new Error(stops.problem);
  return stops;
}

const texts = (stops: readonly ProgramStop[]) => stops.map(({ stopped }) => stopped.replace(/ at 0x[0-9a-f]+/, ""));
const END = "it ended with 0";

test.skipIf(!hasQemu)("a loop that writes after its block stops once, with who got the block", async () => {
  const stops = await run("a");
  expect(texts(stops)).toEqual(["it writes 1 byte, right after the 24 bytes that malloc gave", END]);
  expect(stops[0]!.calls[0]!.where).toStartWith("fill+");
  expect(stops[0]!.block).toMatchObject({ size: 24n, givenTo: expect.stringMatching(/^make\+/), freedBy: null });
}, 180_000);

test.skipIf(!hasQemu)("a write to a block that is free says who freed it", async () => {
  const stops = await run("f");
  expect(texts(stops)).toEqual(["it writes 1 byte, in 100 bytes that are free already", END]);
  expect(stops[0]!.block!.freedBy).toStartWith("drop+");
}, 180_000);

test.skipIf(!hasQemu)("a write before the block, one of libc and one of the system count too", async () => {
  expect(texts(await run("b"))).toEqual(["it writes 1 byte, 1 byte before the 64 bytes that malloc gave", END]);
  expect(texts(await run("l hello"))).toEqual(["it writes 1 byte, right after the 5 bytes that malloc gave", END]);
  expect(texts(await run("s"))).toEqual(["the call read of the system wrote 3 bytes, right after the 16 bytes that malloc gave", END]);
}, 180_000);

test.skipIf(!hasQemu)("a process that fork made knows the blocks from before", async () => {
  const stops = await run("p");
  expect(texts(stops)).toEqual(["it writes 1 byte, right after the 24 bytes that malloc gave", END]);
  expect(stops[0]!.process).not.toBe(stops[1]!.process);
}, 180_000);

test.skipIf(!hasQemu)("a program without mistakes does not stop, also with threads and all the functions of the heap", async () => {
  const stops = await run("g", null, ["write", "read"]);
  expect(texts(stops)).toEqual([END]);
  expect(stops[0]!.notes).toEqual(["it did not write next to a block of malloc, or in one that is free", "it did not read next to a block of malloc, or in one that is free"]);
}, 180_000);

test.skipIf(!hasQemu)("a loop that reads after its block stops once, and a read after free says who freed it", async () => {
  const stops = await run("r", null, ["read"]);
  expect(texts(stops)).toEqual(["it reads 1 byte, right after the 24 bytes that malloc gave", END]);
  expect(stops[0]!.calls[0]!.where).toStartWith("sum+");
  const freed = await run("u", null, ["read"]);
  expect(texts(freed)).toEqual(["it reads 1 byte, in 100 bytes that are free already", END]);
  expect(freed[0]!.block!.freedBy).toStartWith("drop+");
}, 180_000);

test.skipIf(!hasQemu)("a function of libc that needs too much stops at its start, with all the bytes", async () => {
  const stops = await run("m 29", null, ["read"]);
  expect(texts(stops)).toEqual(["it reads 5 bytes, right after the 24 bytes that malloc gave", END]);
  expect(stops[0]!.registers.find(({ label }) => label === "rdx")!.value).toBe("0x1d");
  expect(texts(await run("m 24", null, ["read"]))).toEqual([END]);
  expect(texts(await run("t", null, ["read"]))[0]).toMatch(/^it reads \d+ bytes?, right after the 16 bytes that malloc gave$/);
}, 180_000);

test.skipIf(!hasQemu)("a read of the system counts, and bad-read says nothing about writes", async () => {
  expect(texts(await run("w", null, ["read"]))).toEqual(["the call write of the system read 100 bytes, in 100 bytes that are free already", END]);
  expect(texts(await run("a", null, ["read"]))).toEqual([END]);
  expect(texts(await run("u"))).toEqual([END]);
}, 180_000);

test.skipIf(!hasQemu)("a crash that is not at a block is not proof of a good heap", async () => {
  const stops = await run("");
  expect(texts(stops)).toEqual(["SIGSEGV", "SIGSEGV ended it"]);
  expect(stops.at(-1)!.notes.at(-1)).toContain("--at bad-read sees those");
}, 180_000);

test.skipIf(!hasQemu)("the condition also chooses the bad writes", async () => {
  const stops = await run("a", parseCondition("rsp==0", NO_FILE) as Condition);
  expect(texts(stops)).toEqual([END]);
  expect(stops[0]!.notes[0]).toStartWith("--if left out 1 stop");
}, 180_000);

test.skipIf(!hasQemu)("an atomic read counts, a text that is nowhere crashes the program and not QEMU, and what --record reads is not of the program", async () => {
  expect(texts(await run("c", null, ["read"]))).toEqual(["it reads 4 bytes, in 64 bytes that are free already", END]);
  expect(texts(await run("x", null, ["read"]))).toEqual(["SIGSEGV", "SIGSEGV ended it"]);
  expect(texts(await run("i", null, ["read"], () => {}))).toEqual([END]);
}, 180_000);

test("a program without malloc says it", async () => {
  const open = await openProgram(STORES);
  const server = serverCommand("stores", join(folder, "log"), "env -i gdbserver - ./stores");
  const answer = await runProgram(open, STORES, server, async () => null, new LibraryStore(folder), { stopAt: stopAt(open, STORES, "bad-write"), condition: null, reads: [], stops: 1, seconds: 10 }, () => {});
  expect((answer as { problem: string }).problem).toContain("does not find malloc");
});

test("a bad read is not a bad write", () => {
  expect(parseStop("T05thread:01;gander.read:4052b8,8;").reason).toMatchObject({ kind: "badUse", how: "read", size: 8 });
});

test("the stop has the nearest block, or none", () => {
  expect(parseStop("T05thread:01;gander.heap:4052b8,1,4052a0,18,1,401210,401220;syscall_return:0;").reason).toEqual({
    kind: "badUse", how: "write", address: 0x4052b8n as never, size: 1, call: 0, block: { at: 0x4052a0n as never, size: 24n, isFree: true, givenTo: 0x401210n as never, freedBy: 0x401220n as never },
  });
  expect(parseStop("T05thread:01;gander.heap:4052b8,8;").reason).toMatchObject({ size: 8, block: null, call: null });
});
