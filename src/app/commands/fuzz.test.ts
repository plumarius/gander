import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { startEmulator } from "../../emulator/index.ts";

const FUZZ = join(import.meta.dir, "../../../tests/fixtures/elf/fuzz.so");
const folder = await mkdtemp(join(tmpdir(), "gander-fuzz-"));
afterAll(() => rm(folder, { recursive: true }));

const channel = startEmulator();
const isBuilt = !("problem" in channel);
if (isBuilt) channel.close();

async function gander(...args: string[]) {
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "../main.ts"), ...args], {
    cwd: folder, env: { ...process.env, XDG_CACHE_HOME: folder, XDG_DATA_HOME: folder }, stdout: "pipe", stderr: "pipe",
  });
  const [out, error] = await Promise.all([text(run.stdout), text(run.stderr)]);
  return { out, error };
}
const answerOf = ({ out }: { out: string }) => JSON.parse(out).answer;

test.skipIf(!isBuilt)("fuzz keeps what it finds, gives a command that repeats it, and goes on from there", async () => {
  await Bun.write(join(folder, "seed.bin"), "IMG1");
  const first = answerOf(await gander("fuzz", FUZZ, "read_image", "input", "size", "--seed", "seed.bin", "--seconds", "1", "--json"));
  const [{ where, stopped, file }] = first.places;
  expect(file).toBe(`fuzz-read_image/crashes/${where}-read.bin`);
  // The ones that stop it are there too, or they would be lost when the user ends gander.
  expect((await readdir(join(folder, first.inputs.folder))).length).toBeGreaterThan(first.inputs.count);
  expect(answerOf(await gander(...first.again.split(" ").slice(1), "--json"))).toMatchObject({ stopped, where });

  // Without a seed and in so little time, only the folder can have the input.
  const second = answerOf(await gander("fuzz", FUZZ, "read_image", "input", "size", "--seconds", "0.3", "--json"));
  expect(second.places).toEqual([expect.objectContaining({ where, file })]);
}, 180_000);

test.skipIf(!isBuilt)("fuzz needs to know which argument changes, and seeds that exist", async () => {
  expect((await gander("fuzz", FUZZ, "read_image", "bytes:00", "size")).error).toContain("one argument has to be input, or text");
  expect((await gander("fuzz", FUZZ, "read_image", "input", "size", "--seed", "none.bin")).error).toContain("gander cannot read none.bin");
  expect((await gander("emulate", FUZZ, "read_image", "file:none.bin", "0")).error).toContain("gander cannot read the file none.bin");
});

test.skipIf(!isBuilt)("an exception that the callers can catch is not a finding", async () => {
  const program = join(import.meta.dir, "../../../tests/fixtures/emulation/throws");
  const { places, unfinished, runs } = answerOf(await gander("fuzz", program, "not_caught", "text", "--seconds", "1", "--json"));
  expect({ places, unfinished }).toEqual({ places: null, unfinished: [] });
  expect(runs).toBeGreaterThan(0);
});

test.skipIf(!isBuilt)("two bugs in a library are two places", async () => {
  const program = join(import.meta.dir, "../../../tests/fixtures/emulation/shares");
  const { places } = answerOf(await gander("fuzz", program, "parse", "input", "--seconds", "2", "--json"));
  expect(places.map(({ where }: { where: string }) => where)).toEqual(expect.arrayContaining(["librules.so:read_first", "librules.so:read_second"]));
}, 30_000);

test.skipIf(!isBuilt)("new code in a library is worth an input too", async () => {
  const program = join(import.meta.dir, "../../../tests/fixtures/emulation/shares");
  const { places, blocks } = answerOf(await gander("fuzz", program, "parse_word", "text", "--seconds", "5", "--json"));
  expect(places).toEqual([expect.objectContaining({ where: expect.stringMatching(/^librules\.so:read_word/) })]);
  expect(blocks).toEqual([{ file: "shares", ran: 1, all: 1 }, { file: "librules.so", ran: expect.any(Number), all: expect.any(Number) }]);
  expect(blocks[1].ran).toBe(blocks[1].all);
}, 30_000);

test.skipIf(!isBuilt)("fuzz names the library that is not here", async () => {
  await Bun.write(join(folder, "shares"), Bun.file(join(import.meta.dir, "../../../tests/fixtures/emulation/shares")));
  expect(answerOf(await gander("fuzz", "shares", "parse", "input", "--seconds", "0.5", "--json")).note).toContain("librules.so, libutil.so are not here: give the folder with --libraries");
}, 30_000);

test.skipIf(!isBuilt)("a stop after a name that dlsym did not find says so", async () => {
  const program = join(import.meta.dir, "../../../tests/fixtures/emulation/finds");
  const { places } = answerOf(await gander("fuzz", program, "call_nobody", "text", "--seconds", "1", "--json"));
  expect(places).toMatchObject([{ note: ["dlsym gives 0 for names that a real system could have: level_of_nobody"] }]);
}, 30_000);
