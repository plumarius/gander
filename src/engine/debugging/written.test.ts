import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { LOUD } from "../../debugger/testServer.ts";
import { LibraryStore } from "./libraryStore.ts";
import { qemuProgram } from "./qemuServer.ts";
import { runProgram } from "./runProgram.ts";
import { StopPoints } from "./stopPoints.ts";
import { openProgram } from "./testProgram.ts";
import { cutNotes } from "./written.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));
const hasQemu = await hasImage();

const ALL = Uint8Array.from({ length: 20000 }, (_, at) => at);

async function run(words: string, onOutput: ((bytes: Uint8Array) => void) | null) {
  const open = await openProgram(LOUD);
  const stops = await runProgram(open, LOUD, await qemuProgram(open.image, LOUD, [], { words, onOutput }), async () => null, new LibraryStore(folder), { stopAt: new StopPoints(), condition: null, reads: [], stops: 9, seconds: 2 }, () => {});
  if ("problem" in stops) throw new Error(stops.problem);
  const { stopped, notes } = stops.at(-1)!;
  return { stopped, notes };
}

test.skipIf(!hasQemu)("who asks gets all that the program wrote and nothing of QEMU, after a crash and when the time ends it", async () => {
  const all = { crash: [] as Uint8Array[], wait: [] as Uint8Array[] };
  const [crash, wait] = await Promise.all([run("", (bytes) => all.crash.push(bytes)), run("wait", (bytes) => all.wait.push(bytes))]);
  expect(Buffer.concat(all.crash).equals(ALL)).toBe(true);
  expect(Buffer.concat(all.wait).equals(ALL)).toBe(true);
  expect(crash).toEqual({ stopped: "SIGSEGV ended it", notes: ["output has only the last 4096 letters"] });
  expect(wait).toMatchObject({ notes: ["gander ended it after 2 s. --seconds gives it more", "output has only the last 4096 letters"] });
}, 180_000);

test.skipIf(!hasQemu)("without all the bytes, the answer says how many there were", async () => {
  expect(await run("", null)).toEqual({ stopped: "SIGSEGV ended it", notes: ["output has only the last 4096 letters of the 20000 bytes that the program wrote. --output saves all of them"] });
}, 180_000);

test("a complete output has no note, and with another server there is no option to save it", () => {
  expect(cutNotes({ text: "ready", cutFrom: null }, "ssh linux")).toEqual([]);
  expect(cutNotes({ text: "end", cutFrom: 9000 }, "ssh linux")).toEqual(["output has only the last 3 letters of the 9000 bytes that the program wrote"]);
});
