import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROGRAM, serverCommand } from "../../debugger/testServer.ts";
import { type Address, address } from "../../shared/index.ts";
import type { FindFile } from "../crash/core/moduleFiles.ts";
import type { Resume, RunView } from "../run/run.ts";
import { DebugSession } from "./debugSession.ts";
import { LibraryStore } from "./libraryStore.ts";
import { placeAt, StopPoints } from "./stopPoints.ts";
import { functionNamed, inProgram, open, openProgram } from "./testProgram.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
let log = "";
let tests = 0;
let run: DebugSession | null = null;
beforeEach(() => { log = join(folder, `log-${tests++}`); }); // a server can write its own after the next test starts
afterEach(async () => {
  await run?.stop();
  run = null;
});
process.on("exit", () => void rm(folder, { recursive: true }));

const flat = (view: RunView) => ({ ...view, at: view.at && view.at.address });
const noFiles: FindFile = async () => null;
const store = new LibraryStore(join(folder, "libraries"));

/** Starts a session whose name starts with the argument of the program. */
async function start(session: string, breakpoints: readonly Address[] = [], remote?: string) {
  const started = await DebugSession.start(open, PROGRAM, serverCommand(session, log, remote), new StopPoints(breakpoints.map((at) => placeAt(inProgram(at)))), noFiles, store);
  if ("problem" in started) throw new Error(started.problem);
  run = started.run;
  return flat(started.view);
}

async function go(how: Resume | Resume["kind"]) {
  const view = await run!.resume(typeof how === "string" ? ({ kind: how } as Resume) : how);
  if (view === null || "problem" in view) throw new Error(view?.problem ?? "the connection ended");
  return flat(view);
}
const goTo = (at: bigint) => go({ kind: "runTo", at: inProgram(address(at)) });
const setBreakpoint = (at: Address, isOn: boolean) => run!.setBreakpoint(inProgram(at), isOn);
const registerOf = (view: Pick<RunView, "registers">, name: string) => view.registers.find(({ label }) => label === name);

/** What the server was asked, when it ends. */
async function readLog(): Promise<string[]> {
  while (!(await Bun.file(log).exists())) await Bun.sleep(20);
  return (await Bun.file(log).text()).split("\n");
}

test("a program starts at its entry point, and its addresses are those of the file", async () => {
  const view = await start("start");
  expect(view).toMatchObject({ kind: "process", at: open.image.entry, stopped: "it is paused", isBad: false, ended: false, steps: null });
  expect((await goTo(functionNamed("main"))).at).toBe(functionNamed("main"));
  const inMain = await goTo(0x12b2n);
  expect(registerOf(inMain, "rdi")).toMatchObject({ meaning: '"ready"', changed: true });
  expect((await go("step")).at).toBe(address(0x10c0n)); // the import stub
  expect((await go("step")).at).toBe(address(0x10c4n));
  const inPuts = await go("step");
  expect(inPuts).toMatchObject({ at: null, stopped: "it is paused, in libc.so.6" });
  expect(inPuts.calls.map(({ where }) => where)).toEqual(["libc.so.6", "main+0x35", "libc.so.6", "libc.so.6", "_start+0x1f"]);
  expect((await go("stepOut")).at).toBe(address(0x12b7n));
});

test("a step over runs what a call does, unless there is a breakpoint in it", async () => {
  await start("calls");
  await goTo(0x131cn); // the call to qsort, which calls `compare`
  await setBreakpoint(functionNamed("twice"), true);
  expect((await go("stepOver")).at).toBe(functionNamed("twice"));
  await setBreakpoint(functionNamed("twice"), false);
  expect((await goTo(0x1321n)).at).toBe(address(0x1321n));
  const last = await go("run");
  expect(last).toMatchObject({ at: null, stopped: "it ended with 3", isBad: false, ended: true });
  expect(last.output).toBe("ready\n");
});

test("a program goes on from a breakpoint, and stops there the next time", async () => {
  const inSum = 0x124bn; // it calls itself twice
  await start("start-loop", [address(inSum)]);
  const depths = [await goTo(inSum), await go("run"), await go("run")].map((view) => registerOf(view, "rdi")!.value);
  expect(depths).toEqual(["0x2", "0x1", "0x0"]);
  expect((await go("run")).ended).toBe(true);
});

test("a step out ends in the call that is waiting, and not in one inside it", async () => {
  await start("start-out");
  await goTo(0x125bn);
  await goTo(functionNamed("sum"));
  const out = await go("stepOut");
  expect(out.at).toBe(address(0x1260n));
  expect(registerOf(out, "rbx")!.value).toBe("0x2");
});

test("a step over a call to the same function ends in the same call", async () => {
  await start("start-over");
  await goTo(0x125bn);
  const over = await go("stepOver");
  expect(over.at).toBe(address(0x1260n));
  expect(registerOf(over, "rbx")!.value).toBe("0x2");
});

test("the calls of a deep recursion need more of the stack than the first pages", async () => {
  await start("deep", [address(0x124fn)]); // in the last call of `sum`
  const { calls } = await go("run");
  expect(calls).toHaveLength(505);
  expect(calls.slice(-4).map(({ where }) => where.replace(/\+.*/, ""))).toEqual(["main", "libc.so.6", "libc.so.6", "_start"]);
});

test("running to a place stops before it at a breakpoint, and keeps the one of that place", async () => {
  const at = address(0x122cn); // in `compare`, after its first call to `twice`
  await start("compare", [at, functionNamed("twice")]);
  expect((await goTo(at)).at).toBe(functionNamed("twice"));
  expect((await go("stepOver")).at).toBe(address(0x1218n));
  expect((await go("run")).at).toBe(at);
});

test("a signal stops the program, which gets it when it goes on", async () => {
  await start("signal", [functionNamed("on_signal")]);
  expect(await go("run")).toMatchObject({ at: null, stopped: "SIGUSR1, in libc.so.6", isBad: true });
  const inHandler = await go("run");
  expect(inHandler).toMatchObject({ at: functionNamed("on_signal"), stopped: "it is paused" });
  expect(registerOf(inHandler, "rdi")!.value).toBe("0xa"); // the number of Linux, and not the one of GDB
  expect((await go("run")).stopped).toBe("it ended with 3");
});

test("a bad access says which memory it was, and then the signal ends the program", async () => {
  await start("null");
  expect(await go("run")).toMatchObject({ at: 0x1279n, stopped: "SIGSEGV at 0x10", isBad: true, ended: false });
  expect(await go("run")).toMatchObject({ at: null, stopped: "SIGSEGV ended it", isBad: true, ended: true });
});

test("a program that never ends stops when the user says so", async () => {
  await start("wait");
  const running = go("run");
  await Bun.sleep(100);
  run!.interrupt();
  expect(await running).toMatchObject({ stopped: "it was stopped while it ran, in libc.so.6", isBad: false, ended: false });
});

test("a stop that the user asks for before the program runs is not lost", async () => {
  await start("start-interrupt");
  const going = goTo(0x125bn);
  run!.interrupt();
  expect(await going).toMatchObject({ at: open.image.entry, stopped: "it was stopped while it ran" });
});

test("a program that gander started ends with it, also while it runs", async () => {
  await start("wait-end");
  void run!.resume({ kind: "run" });
  await Bun.sleep(100);
  await run!.stop();
  run = null;
  expect((await readLog()).at(-1)).toBe("k");
});

test("the user can look at another thread and step it, and the first one does not stop twice", async () => {
  const path = join(PROGRAM, "../threads");
  const at = (offset: bigint) => ({ path, address: address(offset) });
  const work = at(0x1246n);
  const started = await DebugSession.start(await openProgram(path), path, serverCommand("threads", log, "env -i gdbserver - ./threads"), new StopPoints([placeAt(work)]), noFiles, store);
  if ("problem" in started) throw new Error(started.problem);
  run = started.run;
  const first = await go("run");
  const namesOf = ({ threads }: Pick<RunView, "threads">) => threads.map(({ name, isActive }) => `${name.replace(/\d+$/, "N")}${isActive ? "*" : ""}`);
  expect(namesOf(first)).toEqual(["threads N", "a<sleeper> N", "threads N*"]);
  expect(first.calls.map(({ where }) => where).slice(0, 2)).toEqual(["work", "worker+0x16"]);

  const main = (await run.selectThread(first.threads[0]!.id)) as RunView;
  expect(namesOf(main)).toEqual(["threads N*", "a<sleeper> N", "threads N"]);
  expect(main).toMatchObject({ at: null, stopped: "another thread stopped, in libc.so.6" });
  expect(main.calls.some(({ where }) => where.startsWith("main+"))).toBe(true);
  expect(registerOf(main, "rsp")!.value).not.toBe(registerOf(first, "rsp")!.value);
  expect(await run.selectThread("1")).toEqual({ problem: "The thread 1 ended" });

  await run.selectThread(first.threads[2]!.id);
  expect((await go("step")).at).toBe(address(0x124an));
  expect((await run.resume({ kind: "run" })) as RunView).toMatchObject({ at: work, calls: [{}, { where: "worker+0x22" }, {}, {}] });
  expect((await go("run")).stopped).toBe("it ended with 18");
});

test("a step out is of the thread that the user looks at", async () => {
  const path = join(PROGRAM, "../threads");
  const createsWorker = { path, address: address(0x12ebn) };
  const started = await DebugSession.start(await openProgram(path), path, serverCommand("threads-out", log, "env -i gdbserver - ./threads"), new StopPoints(), noFiles, store);
  if ("problem" in started) throw new Error(started.problem);
  run = started.run;
  const { threads } = await go({ kind: "runTo", at: createsWorker });
  await run.selectThread(threads[1]!.id); // it waits for the worker
  const out = await go("stepOut");
  expect(out.threads.find(({ isActive }) => isActive)!.name).toStartWith("a<sleeper>");
  expect(out.calls[0]!.where).toBe("sleeper+0x16");
});

test("a process that ran before goes on alone, without breakpoints", async () => {
  const at = address(0x1367n); // in the loop
  const view = await start("wait-attached", [at], "./program w > /dev/null & exec sudo gdbserver --attach - $!");
  expect(view).toMatchObject({ stopped: "it is paused, in libc.so.6", isBad: false });
  expect((await go("run")).at).toBe(at);
  await run!.stop();
  run = null;
  expect((await readLog()).slice(-2)).toEqual([expect.stringMatching(/^z0,\w+367,1$/), "D"]);
});

test("a process of another file, and a command that is not gdbserver, are problems", async () => {
  const other = await openProgram(join(PROGRAM, "../../core/program"));
  expect(await DebugSession.start(other, "other", serverCommand("start-other", log), new StopPoints(), noFiles, store)).toEqual({ problem: "the process is of another file" });
  expect(await DebugSession.start(open, PROGRAM, "echo no such machine >&2", new StopPoints(), noFiles, store)).toEqual({ problem: "there is no debugger there: no such machine" });
});

test("the calls go through a library, and a step in it works as in the program", async () => {
  const folder = join(PROGRAM, "../../core");
  const [path, library] = [join(folder, "program"), join(folder, "libwalk.so")];
  const afterCall = { path: library, address: address(0x1035n) };
  let files: FindFile = noFiles;
  const started = await DebugSession.start(await openProgram(path), path, serverCommand("library", log, "env -i gdbserver - ./fx/program"), new StopPoints([placeAt(afterCall)]), (module) => files(module), store);
  if ("problem" in started) throw new Error(started.problem);
  run = started.run;
  const inVisit = { path, address: address(0x1040n) };
  await run.setBreakpoint(inVisit, true);
  const callsOf = (view: Pick<RunView, "calls">) => view.calls.map(({ at, where }) => `${where} ${at?.address.toString(16)}`);
  // Without the file of the library, its rules for the stack come from the memory of the process.
  expect(callsOf(await go("run"))).toEqual(["sub_1040 1040", "libwalk.so undefined", "sub_1080+0x73 10f3", "sub_1020+0x4 1024"]);
  files = async (module) => (module.path.endsWith("libwalk.so") ? library : null);
  const view = (await run.look(files))!; // the breakpoint in the library is there now
  expect(callsOf(view)).toEqual(["sub_1040 1040", "walk 1034", "sub_1080+0x73 10f3", "sub_1020+0x4 1024"]);
  expect((await run.resume({ kind: "run" })) as RunView).toMatchObject({ at: afterCall, calls: [{ where: "walk" }, {}, {}] });
  expect((await go("step")).at).toBe(address(0x1039n));
  await run.resume({ kind: "runTo", at: { path: library, address: address(0x1032n) } });
  await run.setBreakpoint(inVisit, false);
  expect(((await run.resume({ kind: "stepOver" })) as RunView).stopped).toBe("SIGSEGV at 0x10");
});

test("a library that is only in the computer of the process comes from there, and only once", async () => {
  const path = join(PROGRAM, "../../core/program");
  const image = await openProgram(path);
  const startAgain = async (session: string) => {
    const started = await DebugSession.start(image, path, serverCommand(session, log, "env -i gdbserver - ./fx/program"), new StopPoints([placeAt({ path, address: address(0x1040n) })]), noFiles, store);
    if ("problem" in started) throw new Error(started.problem);
    run = started.run;
    return (await run.resume({ kind: "run" })) as RunView;
  };
  expect((await startAgain("library-remote")).calls[1]).toMatchObject({ at: null, where: "libwalk.so" });
  expect(await run!.getLibrary("libother.so")).toBeNull();
  const file = (await run!.getLibrary("libwalk.so"))!;
  expect(await Bun.file(file).bytes()).toEqual(await Bun.file(join(path, "../libwalk.so")).bytes());
  expect(await run!.setBreakpoint({ path: file, address: address(0x1035n) }, true)).toBe(true);
  expect(((await run!.resume({ kind: "run" })) as RunView).at).toEqual({ path: file, address: address(0x1035n) });
  await run!.stop();
  expect((await startAgain("library-kept")).calls[1]).toMatchObject({ at: { path: file }, where: "walk" });
});

test("a library that changed on the disk after the process started is not the one of the process", async () => {
  const path = join(PROGRAM, "../../core/program");
  const change = "rm -rf changed && cp -r fx changed && { (sleep 4; cp program changed/new; mv changed/new changed/libwalk.so) > /dev/null 2>&1 < /dev/null & }";
  const started = await DebugSession.start(await openProgram(path), path, serverCommand("library-changed", log, `${change}; exec env -i gdbserver - ./changed/program`), new StopPoints(), noFiles, new LibraryStore(join(folder, "empty")));
  if ("problem" in started) throw new Error(started.problem);
  run = started.run;
  if (process.env.GANDER_RECORD !== undefined) await Bun.sleep(5000);
  expect(await run.getLibrary("libwalk.so")).toBeNull();
});
