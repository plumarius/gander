import { afterAll, beforeAll, expect, test } from "bun:test";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { address } from "../../../shared/index.ts";
import { openProgram } from "../../debugging/testProgram.ts";
import type { RunView } from "../../run/run.ts";
import { Links } from "../../session/links.ts";
import { Running } from "../../session/running.ts";

const FIXTURES = join(import.meta.dir, "../../../../tests/fixtures/core");
/** What gdb says about each thread. */
const expected: Record<string, Record<string, string>> = await Bun.file(join(FIXTURES, "threads.json")).json();
let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "gander-core-"));
  for (const name of ["program", "threads"]) await writeFile(join(folder, `${name}.core`), Bun.gunzipSync(await Bun.file(join(FIXTURES, `${name}.core.gz`)).bytes()));
});
afterAll(() => rm(folder, { recursive: true }));

async function start(core: string, path = join(FIXTURES, core)) {
  const running = new Running(await openProgram(path), path, new Links(path), folder, () => {}, () => {});
  return { running, view: await running.openCore(join(folder, `${core}.core`), []) };
}

async function open(core: string, path?: string) {
  const { running, view } = await start(core, path);
  if ("problem" in view) throw new Error(view.problem);
  return { running, view };
}

/** The numbers of the registers. gander leaves out an empty xmm. */
const numbersOf = ({ registers }: RunView) =>
  Object.fromEntries(registers.filter(({ label }) => label !== "flags").map(({ label, value }) => [label, BigInt(value.startsWith("0x") ? value : `0x${value}`)]));

test("a core dump has the registers of each thread, as gdb gives them", async () => {
  const { running, view } = await open("threads");
  expect(view).toMatchObject({ kind: "core", stopped: "SIGSEGV at 0x10, which is not in memory. The next calls need the file libc.so.6", isBad: true, ended: false });
  expect(view.threads).toHaveLength(2);
  expect(view.threads.map(({ id }) => id).toSorted()).toEqual(Object.keys(expected).toSorted());
  for (const { id } of view.threads) {
    const thread = (await running.selectThread(id)) as RunView;
    expect(thread.threads.find(({ isActive }) => isActive)?.id).toBe(id);
    const { rip, eflags, ...registers } = expected[id]!;
    expect(numbersOf(thread)).toEqual(Object.fromEntries(Object.entries(registers).flatMap(([name, value]) => (name.startsWith("xmm") && value === "0x0" ? [] : [[name, BigInt(value)]]))));
    expect(await running.findInRun("rip")).toMatchObject({ kind: "code" });
    const flags = thread.registers.find(({ label }) => label === "flags")!.value.split(" ");
    expect(flags.includes("ZF")).toBe((Number(eflags) & 0x40) !== 0);
    expect(flags.includes("CF")).toBe((Number(eflags) & 1) !== 0);
  }
});

test("another thread says that it did not crash, and has its own calls", async () => {
  const { running, view } = await open("threads");
  expect(view.calls.slice(0, 2).map(({ where }) => where)).toEqual(["crash+0xe", "main+0x4f"]);
  const other = (await running.selectThread(view.threads[1]!.id)) as RunView;
  expect(other).toMatchObject({ isBad: false, stopped: "another thread crashed, in libc.so.6. The next calls need the file libc.so.6" });
  expect(other.calls.map(({ where }) => where)).toEqual(["libc.so.6"]);
});

test("the memory that is not in the dump comes from the files", async () => {
  const { running, view } = await open("threads");
  const { path } = view.calls[0]!.at!;
  // Linux wrote the pages that the program changed, and the text is in one that it did not change.
  const text = await running.findInRun({ path, address: address(0x2020n) });
  if (!("kind" in text) || text.kind !== "memory") throw new Error("there is no memory");
  const page = (await running.memory(text.at, text.at, 1, 32))!;
  expect(page.region).toBe("threads");
  expect(Buffer.from(page.rows.at(-1)!.bytes).toString()).toBe("a string that is only in the fil");
  // The dump has the value that the program wrote, and the file has zeros.
  const shown = await running.findInRun({ path, address: address(0x4028n) });
  if (!("kind" in shown) || shown.kind !== "memory") throw new Error("there is no memory");
  expect((await running.memory(shown.at, shown.at, 1, 8))!.rows.at(-1)!.pointers).toMatchObject([{ at: shown.at, value: `0x${text.at.toString(16)}` }]);
  expect(await running.memory(address(0x10n), address(0x10n), 1, 8)).toBeNull();
});

test("the memory of a library needs its file", async () => {
  const { running, view } = await open("threads");
  const other = (await running.selectThread(view.threads[1]!.id)) as RunView;
  const code = BigInt(expected[other.threads[1]!.id]!.rip!);
  const rows = (await running.memory(address(code), address(code), 1, 16))!;
  expect(rows.region).toBe("libc.so.6");
  expect(rows.rows.every(({ bytes }) => bytes.length === 0)).toBe(true);
});

test("each stack has a name, and a core dump cannot run", async () => {
  const { running, view } = await open("threads");
  for (const { id } of view.threads) {
    await running.selectThread(id);
    const top = await running.findInRun("rsp");
    if (!("kind" in top) || top.kind !== "memory") throw new Error("there is no stack");
    expect((await running.memory(top.at, top.at, 1, 16))!.region).toBe(`[stack of thread ${id}]`);
  }
  expect(await running.resume({ kind: "step" })).toEqual({ problem: "A core dump cannot run" });
});

test("a library adds calls when gander finds its file", async () => {
  const path = join(folder, "program");
  await cp(join(FIXTURES, "program"), path);
  const { running, view } = await open("program", path);
  expect(view.stopped).toEndWith("The next calls need the file libwalk.so");
  const more = (await running.look([FIXTURES]))!;
  expect(more.calls.length).toBeGreaterThan(view.calls.length);
  expect(more.calls[2]).toMatchObject({ where: "restore", at: { address: 0x1001n } }); // not the byte before it, which is in no function
  expect(more.calls[5]).toMatchObject({ where: "walk", at: { path: join(FIXTURES, "libwalk.so") } });
  expect(more.stopped).not.toContain("need the file");
});

test("a core dump of another program says which one it is of", async () => {
  expect((await start("program", join(FIXTURES, "threads"))).view).toEqual({ problem: "the core dump is of program, and it does not have threads" });
  const renamed = join(folder, "other/program");
  await cp(join(FIXTURES, "threads"), renamed);
  expect((await start("program", renamed)).view).toEqual({ problem: "the core dump has another version of program: its build ID is different" });
});
