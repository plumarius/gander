import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROGRAM, serverCommand } from "../../debugger/testServer.ts";
import { address } from "../../shared/index.ts";
import type { MemoryView } from "../run/liveMemory.ts";
import type { RunView } from "../run/run.ts";
import { DebugSession } from "./debugSession.ts";
import { LibraryStore } from "./libraryStore.ts";
import { StopPoints } from "./stopPoints.ts";
import { functionNamed, inProgram, open } from "./testProgram.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
process.on("exit", () => void rm(folder, { recursive: true }));
let started: DebugSession;
afterEach(() => started.stop());

async function start(session: string): Promise<DebugSession> {
  const result = await DebugSession.start(open, PROGRAM, serverCommand(session, join(folder, session)), new StopPoints(), async () => null, new LibraryStore(folder));
  if ("problem" in result) throw new Error(result.problem);
  return (started = result.run);
}
const goTo = (run: DebugSession, at: bigint) => run.resume({ kind: "runTo", at: inProgram(address(at)) });

test("the memory of the process has what the program writes, and says what changed", async () => {
  const run = await start("start-memory");
  await goTo(run, 0x129cn); // mov dword ptr [rsp], 3
  const stack = await run.find("rsp");
  if (!("kind" in stack) || stack.kind !== "memory") throw new Error("the stack is memory");
  const read = async () => (await run.memory(stack.at, stack.at, 4, 16))!;
  const rowOfTop = (view: MemoryView) => view.rows.find((row) => row.address === stack.at)!;
  const before = await read();
  expect(before.region).toBe("[stack]");
  expect(before.rows.some(({ pointers }) => pointers.some(({ meaning }) => meaning.startsWith("libc.so.6+")))).toBe(true); // where main returns
  await run.resume({ kind: "step" });
  const after = await read();
  expect([...rowOfTop(after).bytes.subarray(0, 4)]).toEqual([3, 0, 0, 0]);
  const wasDifferent = [...rowOfTop(before).bytes.keys()].filter((i) => rowOfTop(before).bytes[i] !== rowOfTop(after).bytes[i]);
  expect(wasDifferent.length).toBeGreaterThan(0);
  expect(after.rows.map(({ address: at, changed }) => [at, changed]).filter(([, changed]) => (changed as number[]).length > 0)).toEqual([[stack.at, wasDifferent]]);
});

test("an address of the process can be code, memory or nothing, and a place of a file is always memory", async () => {
  const run = await start("start-find");
  const main = functionNamed("main");
  expect(await run.find("rip")).toEqual({ kind: "code", at: { path: PROGRAM, address: open.image.entry! }, module: expect.anything() });
  const bytes = await run.find({ path: PROGRAM, address: main });
  if (!("kind" in bytes) || bytes.kind !== "memory") throw new Error("the code is memory");
  const { region, rows } = (await run.memory(bytes.at, bytes.at, 1, 16))!;
  expect(region).toBe("program");
  expect(rows.flatMap(({ names }) => names.map(({ name }) => name))).toContain("main");
  const variable = `0x${(bytes.at - main + 0x4010n).toString(16)}`; // in the data of the program
  expect(await run.find(variable)).toMatchObject({ kind: "memory" });
  for (const nothing of ["0x10", "rax+", "nothing", ""]) expect(await run.find(nothing)).toHaveProperty("problem");
  expect(await run.memory(address(0x10n), address(0x10n), 1, 16)).toBeNull();
});

test("a question while the process runs waits until it stops", async () => {
  const run = await start("start-turns");
  const going = goTo(run, functionNamed("main"));
  const found = run.find("rip");
  expect(((await going) as RunView).at?.address).toBe(functionNamed("main"));
  expect(await found).toMatchObject({ kind: "code", at: { address: functionNamed("main") } });
});
