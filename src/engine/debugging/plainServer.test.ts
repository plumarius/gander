import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CRASH, qemu, serverCommand } from "../../debugger/testServer.ts";
import type { Resume, RunView } from "../run/run.ts";
import { DebugSession } from "./debugSession.ts";
import { LibraryStore } from "./libraryStore.ts";
import { placeAt, StopPoints } from "./stopPoints.ts";
import { openProgram } from "./testProgram.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));

// QEMU says much less than gdbserver: not that a breakpoint stopped it, nor where, nor the libraries, and it stops for every signal.
test("a server that says little gives the same stops, calls and libraries", async () => {
  const open = await openProgram(CRASH);
  const at = (name: string) => ({ path: CRASH, address: open.functions.addresses(0, 100).find((start) => open.names.ofFunction(start) === name)! });
  const started = await DebugSession.start(open, CRASH, serverCommand("qemu", join(folder, "log"), qemu("crash")), new StopPoints([placeAt(at("factorial"))]), async () => null, new LibraryStore(folder));
  if ("problem" in started) throw new Error(started.problem);
  const { run } = started;
  const go = async (kind: "run" | "stepOver" | "stepOut") => {
    const view = await run.resume({ kind } satisfies Resume) as RunView;
    return { stopped: view.stopped, calls: view.calls.map(({ where }) => where.replace(/\+.*/, "")) };
  };
  const inMain = ["main", "libc.so.6", "libc.so.6", "_start"];
  // It goes on from a breakpoint, and each call inside the function stops again.
  expect((await go("run")).calls).toEqual(["factorial", ...inMain]);
  expect((await go("run")).calls).toEqual(["factorial", "factorial", ...inMain]);
  await run.setBreakpoint(at("factorial"), false);
  // The function also returns to this place from the call inside it.
  expect((await go("stepOut")).calls).toEqual(["factorial", ...inMain]);
  // SIGCHLD does not stop it, and the calls go through libc.
  const { stopped, calls } = await go("run");
  expect(stopped).toStartWith("SIGABRT");
  expect(calls.slice(-6)).toEqual(["libc.so.6", "drop", ...inMain]);
  await run.stop();
  while (!(await Bun.file(join(folder, "log")).exists())) await Bun.sleep(20); // a new recording is written at the end
});
