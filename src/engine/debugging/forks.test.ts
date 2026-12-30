import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { FAMILY, FORKS, LEAVES, SERVICE, STARTER } from "../../debugger/testServer.ts";
import { readCode } from "../listing/readCode.ts";
import { afterPrologue } from "./afterPrologue.ts";
import { type Condition, parseCondition } from "./condition.ts";
import { LibraryStore } from "./libraryStore.ts";
import { type MemoryQuestion, parseMemoryQuestion } from "./readMemory.ts";
import { qemuProgram } from "./qemuServer.ts";
import { runProgram } from "./runProgram.ts";
import { systemCallNumber } from "./systemCalls.ts";
import { NO_FILE, openProgram } from "./testProgram.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));

// A recording has the words of one process. This needs the real QEMU, which `gander run` builds the first time.
const hasQemu = await hasImage();

/** Each stop, with the number of its process from the first one that is there. */
async function run(words: string, stops: number, seconds: number, program = FORKS, inLibrary: string | null = null, systemCalls: readonly number[] = [], condition: Condition | null = null) {
  const open = await openProgram(program);
  const places = systemCalls.length > 0 ? [] : inLibrary === null ? [{ text: "work", address: afterPrologue(open, open.names.find("work")[0]!) }] : [{ text: inLibrary, address: null }];
  const found = await runProgram(open, program, await qemuProgram(open.image, program, [], { words }), async () => null, new LibraryStore(folder), { places, systemCalls, condition, reads: [parseMemoryQuestion("rip:2i", NO_FILE) as MemoryQuestion], stops, seconds }, () => {});
  if ("problem" in found) throw new Error(found.problem);
  const numbers = [...new Set(found.map(({ process }) => process))];
  return found.map(({ process, stopped, variables, threads, notes, memory }) => ({ code: (memory[0]?.code ?? []).map(({ instruction }) => instruction), process: numbers.indexOf(process), stopped, variables: variables.filter((text) => text.startsWith("number")), threads: threads.length, notes }));
}

test.skipIf(!hasQemu)("run stops in all the processes that a program makes, and says which one crashed", async () => {
  const stop = { threads: 0, notes: [] };
  const open = await openProgram(FORKS);
  const code = readCode(open, afterPrologue(open, open.names.find("work")[0]!), 2).map(({ text }) => text!);
  expect(await run("c", 9, 20)).toMatchObject([
    { ...stop, process: 0, stopped: "it got to work", variables: ["number = 1"], code },
    { ...stop, process: 1, stopped: "it got to work", variables: ["number = 2"], code },
    { ...stop, process: 1, stopped: "SIGSEGV at 0x0" },
    { ...stop, process: 1, stopped: "SIGSEGV ended it" },
    { ...stop, process: 2, stopped: "it got to work", variables: ["number = 3"] },
    { ...stop, process: 2, stopped: "it ended with 6" },
  ]);
}, 180_000);

test.skipIf(!hasQemu)("a process goes on after the one that made it, and the time ends all of them", async () => {
  const late = "gander ended it after 5 s. --seconds gives it more";
  const [daemon, both] = await Promise.all([run("d", 9, 5), run("w", 9, 5)]);
  expect(daemon).toMatchObject([
    { process: 0, stopped: "it ended with 0" }, { process: 1, variables: ["number = 4"] }, { process: 1, stopped: "it was stopped, and it is in the call pause of the system", threads: 0, notes: [late] },
  ]);
  expect(both).toHaveLength(3); // both stop at `work`, and at the end there is one line for the other
  expect(both[2]).toMatchObject({ stopped: "it was stopped, and it is in the call pause of the system", threads: 1, notes: [late] });
}, 180_000);

test.skipIf(!hasQemu)("the debugger stays when a program closes all descriptors, or ends all the other processes", async () => {
  const [closes, kills] = await Promise.all([run("c", 9, 20, SERVICE), run("k", 9, 20, SERVICE)]);
  expect(closes.filter(({ stopped }) => stopped === "it got to work").map(({ variables }) => variables[0]).sort()).toEqual(["number = 1", "number = 2", "number = 3"]);
  expect(closes.at(-1)).toMatchObject({ stopped: "it ended with 0", notes: [] });
  expect(kills.map(({ stopped, variables }) => variables[0] ?? stopped)).toEqual(["number = 0", "number = 1", "it ended with 0"]);
}, 180_000);

test.skipIf(!hasQemu)("a signal that comes while the program is stopped does not repeat or hide a stop", async () => {
  const stops = await run("t", 50, 110, SERVICE); // slow on a busy computer
  expect(stops.map(({ stopped, variables }) => variables[0] ?? stopped)).toEqual([...Array.from({ length: 20 }, (_, number) => `number = ${number}`), "it ended with 0"]);
}, 180_000);

/** What the variables or the stop say, without the place of the program. */
async function runStarter(kind: string) {
  const stops = await run(kind, 9, 20, STARTER);
  return { stops: stops.map(({ stopped, variables }) => variables[0] ?? stopped), notes: stops.at(-1)!.notes.map((note) => note.replace(/ \S*\/(\w+)/, " $1")) };
}

test.skipIf(!hasQemu)("the places to stop wait until the program is there again after exec", async () => {
  const [itself, script, shell, hidden] = await Promise.all(["e", "s", "c", "m"].map(runStarter));
  expect(itself).toEqual({ stops: ["number = 1", "number = 2", "it ended with 7"], notes: ["it started starter"] });
  expect(script).toEqual({ stops: ["number = 2", "it ended with 7"], notes: ["it started sh", "it started starter"] });
  expect(shell).toEqual({ stops: ["number = 2", "number = 7", "it ended with 0"], notes: ["it started sh", "it started starter"] });
  const libraries = await run("c", 9, 20, STARTER, "libc:write");
  expect(libraries.map(({ process, stopped }) => [process, stopped])).toEqual([[0, "it got to libc:write"], [1, "it got to libc:write"], [1, "it ended with 0"]]);
  expect(hidden!.stops).toEqual(["number = 2", "it ended with 7"]); // only the memory has the file
}, 180_000);

test.skipIf(!hasQemu)("a process keeps the places to stop when the one that made it starts another program at once", async () => {
  const open = await openProgram(LEAVES);
  const [work, counter] = ["work", "counter"].map((name) => open.names.find(name)[0]!);
  const limits = { places: [{ text: "work", address: work! }], writes: [{ name: "counter", at: { path: LEAVES, address: counter! }, size: 8 }], badUses: new Set(["write"] as const), condition: null, reads: [], stops: 9, seconds: 20 };
  const stops = await runProgram(open, LEAVES, await qemuProgram(open.image, LEAVES, [], { words: "1" }), async () => null, new LibraryStore(folder), limits, () => {});
  if ("problem" in stops) throw new Error(stops.problem);
  expect(stops.map(({ stopped }) => stopped.replace(/ at 0x\w+/, ""))).toEqual(["it got to work", "it writes counter", "it writes 1 byte, right after the 24 bytes that malloc gave", "it ended with 7"]);
  expect(stops.at(-1)!.notes).toEqual([expect.stringMatching(/^it started .*leaves$/)]);
}, 180_000);

/** What `work` of `family` got each time. */
const numbers = async (kind: string) => (await run(kind, 40, 60, FAMILY)).flatMap(({ stopped, variables }) => (stopped === "it got to work" ? variables : [])).sort();

test.skipIf(!hasQemu)("the places to stop are in all the processes of a program with threads, vfork and exec", async () => {
  const [vfork, inThread, besideThread, inThreads, thenThread] = await Promise.all(["v", "t", "o", "f", "c"].map(numbers));
  for (const twice of [vfork, inThread, besideThread]) expect(twice).toEqual(["number = 1", "number = 9"]);
  expect(inThreads).toEqual(Array.from({ length: 12 }, (_, number) => `number = ${number}`).sort());
  expect(thenThread).toEqual(["number = 1"]);
}, 180_000);

test.skipIf(!hasQemu)("a process has the places to stop of the one that made it, and not those of the first one", async () => {
  expect(await numbers("g")).toEqual(["number = 1", "number = 2"]);
}, 180_000);

test.skipIf(!hasQemu)("exec keeps what a system keeps, and fails as in a system", async () => {
  // 0: the variable, the descriptors and the ignored signal are not as in the system.
  expect(await runStarter("v")).toEqual({ stops: ["number = 100", "it ended with 7"], notes: ["it started starter"] });
  // The errors of a file that is not there, one without permission, and one that is not a program.
  expect((await runStarter("f")).stops).toEqual(["number = 2", "number = 13", "number = 8", "it ended with 0"]);
}, 180_000);

test.skipIf(!hasQemu)("a program gets its own signals, also those that the debugger uses", async () => {
  const stops = await run("s", 20, 20, SERVICE);
  expect(stops.map(({ stopped, variables }) => variables[0] ?? stopped.replace(/ at 0x\w+/, ""))).toEqual([
    "SIGINT", "number = 1", "SIGTRAP", "number = 2", "signal 143", "number = 3", "SIGTRAP", "number = 4", "SIGBUS", "number = 5", "it ended with 0",
  ]);
}, 180_000);

test.skipIf(!hasQemu)("a process that ends while another thread of it stops does not wait for ever", async () => {
  const stops = await run("r", 200, 25, SERVICE);
  expect(stops.slice(-2).map(({ stopped, variables }) => variables[0] ?? stopped)).toEqual(["number = 6", "it ended with 0"]);
}, 180_000);

test.skipIf(!hasQemu)("run stops before a system call in all the processes, also after exec, and only when the condition is true", async () => {
  const call = (name: string) => [systemCallNumber(name)!];
  const isFive = parseCondition("rdx==5", NO_FILE) as Condition;
  const [forks, exec, none] = await Promise.all([run("c", 9, 20, FORKS, null, call("write"), isFive), run("e", 9, 20, STARTER, null, call("write"), isFive), run("e", 9, 20, STARTER, null, call("connect"))]);
  const writes = (stops: typeof forks) => stops.filter(({ stopped }) => stopped === "it calls write of the system").length;
  expect([writes(forks), new Set(forks.map(({ process }) => process)).size]).toEqual([3, 3]);
  expect(writes(exec)).toBe(2);
  expect(none.at(-1)!.notes).toContain("it did not get to syscall:connect");
}, 180_000);
