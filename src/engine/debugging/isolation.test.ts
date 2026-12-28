import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { LibraryStore } from "./libraryStore.ts";
import { qemuProgram } from "./qemuServer.ts";
import { runProgram } from "./runProgram.ts";
import { openProgram } from "./testProgram.ts";

const ISOLATED = join(import.meta.dir, "../../../tests/fixtures/debugger/isolated");
const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));

test.skipIf(!(await hasImage()))("a program reaches nothing of this computer, in a container and with bubblewrap", async () => {
  using server = Bun.listen({ hostname: "0.0.0.0", port: 0, socket: { data() {} } });
  process.env.GANDER_SECRET = "a password";
  const program = await qemuProgram((await openProgram(ISOLATED)).image, ISOLATED, [], { words: String(server.port) });
  const stops = await runProgram(await openProgram(ISOLATED), ISOLATED, program, async () => null, new LibraryStore(folder), { places: [], condition: null, reads: [], stops: 9, seconds: 60 }, () => {});
  if ("problem" in stops) throw new Error(stops.problem);
  expect(stops.at(-1)!.output).toEqual([
    "writes in /tmp 1, in its folder 0, in /usr 0",
    "can change the kernel 0",
    "sees other processes 0, variables of the user 0",
    "reaches the computer 0, can be at port 80 1",
  ]);
}, 180_000);
