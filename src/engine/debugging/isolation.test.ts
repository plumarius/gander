import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { LibraryStore } from "./libraryStore.ts";
import { qemuProgram } from "./qemuServer.ts";
import { runProgram } from "./runProgram.ts";
import { StopPoints } from "./stopPoints.ts";
import { openProgram } from "./testProgram.ts";

const ISOLATED = join(import.meta.dir, "../../../tests/fixtures/debugger/isolated");
const LIMITS = join(import.meta.dir, "../../../tests/fixtures/debugger/limits");
const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));

test.skipIf(!(await hasImage()))("a program reaches nothing of this computer, in a container, with bubblewrap and in a virtual machine", async () => {
  using server = Bun.listen({ hostname: "0.0.0.0", port: 0, socket: { data() {} } });
  process.env.GANDER_SECRET = "a password";
  const program = await qemuProgram((await openProgram(ISOLATED)).image, ISOLATED, [], { words: String(server.port) });
  const stops = await runProgram(await openProgram(ISOLATED), ISOLATED, program, async () => null, new LibraryStore(folder), { stopAt: new StopPoints(), condition: null, reads: [], stops: 9, seconds: 60 }, () => {});
  if ("problem" in stops) throw new Error(stops.problem);
  expect(stops.at(-1)!.output).toEqual([
    "writes in /tmp 1, in its folder 0, in /usr 0",
    "can change the kernel 0",
    "sees other processes 0, variables of the user 0",
    "reaches the computer 0, can be at port 80 1",
  ]);
}, 180_000);

/** `isRoot` is as `--root`. */
async function limits(isRoot: boolean, words: string) {
  const program = await qemuProgram((await openProgram(LIMITS)).image, LIMITS, [], { words, isRoot });
  const stops = await runProgram(await openProgram(LIMITS), LIMITS, program, async () => null, new LibraryStore(folder), { stopAt: new StopPoints(), condition: null, reads: [], stops: 9, seconds: 60 }, () => {});
  if ("problem" in stops) throw new Error(stops.problem);
  return stops.at(-1)!.output;
}

test.skipIf(!(await hasImage()))("a program gets its arguments as they are, and only so many processes", async () => {
  // More than a pipe or a connection takes at once, as somebody who looks for an overflow gives. The shell makes them, because Linux takes no command so long.
  const [first, , , last] = await limits(false, `"é" ${"$(printf %0100000d 0) ".repeat(4)}`);
  expect([first, last]).toEqual(["arguments 400002, first bytes c3 a9", "has a limit of processes 1"]);
}, 180_000);

test.skipIf(!(await hasImage(true)))("a server of root can write where servers do, and has a limit of processes too", async () => {
  expect(await limits(true, "a")).toEqual(["arguments 1, first bytes 61 00", "writes in /var/run 1, in /var/lock 1, in /etc 1", "can have 65536 files 1", "has a limit of processes 1"]);
}, 180_000);
