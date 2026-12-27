import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { SERVER } from "../../debugger/testServer.ts";
import { LibraryStore } from "./libraryStore.ts";
import { qemuProgram } from "./qemuServer.ts";
import { runProgram } from "./runProgram.ts";
import { openProgram } from "./testProgram.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));

// This needs the real QEMU, which `gander run` builds the first time.
const hasQemu = await hasImage();

test.skipIf(!hasQemu)("a server ends when it waits after its answer, and a slow one has the time to give it", async () => {
  const open = await openProgram(SERVER);
  const file = join(folder, "question");
  await Bun.write(file, "question\n");
  const answer = async (kind: string, seconds: number) => {
    const program = await qemuProgram(open.image, SERVER, [folder], { words: kind, peers: [{ kind: "send", protocol: "any", port: 8080, files: [file] }] });
    const stops = await runProgram(open, SERVER, program, async () => null, new LibraryStore(folder), { places: [{ text: "work", address: open.names.find("work")[0]! }], condition: null, reads: [], stops: 9, seconds }, () => {});
    if ("problem" in stops) throw new Error(stops.problem);
    const { stopped, output, answers, notes } = stops.at(-1)!;
    return { count: stops.length, stopped, output, answers: answers.map(({ bytes }) => Buffer.from(bytes).toString().trim()), notes };
  };
  const waits = "gander ended it when it waited for more after its answer to --send";
  const [fast, slow, silent, late] = await Promise.all([answer("a", 60), answer("s", 60), answer("n", 60), answer("s", 1)]);
  expect(fast).toEqual({ count: 2, stopped: "it was stopped, and it is in the call accept of the system", output: ["work"], answers: ["answer"], notes: [waits] });
  expect(slow).toEqual({ count: 2, stopped: "it was stopped, and it is in the call read of the system", output: ["work"], answers: ["answer"], notes: [waits] });
  expect(silent).toMatchObject({ count: 2, output: ["work"], answers: [], notes: [waits] });
  expect(late.notes).toContain("gander ended it after 1 s. --seconds gives it more");
}, 180_000);
