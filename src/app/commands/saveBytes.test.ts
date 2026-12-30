import { afterAll, expect, test } from "bun:test";
import { copyFile, link, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));
const FIXTURES = join(import.meta.dir, "../../../tests/fixtures");
const WRITES = join(FIXTURES, "elf/loader-writes.so");

async function gander(...args: string[]) {
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "../main.ts"), ...args], { env: { ...process.env, XDG_CACHE_HOME: folder, XDG_DATA_HOME: folder }, stdout: "pipe", stderr: "pipe" });
  const [out, error, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  return { out, error, code };
}

test("the file has the bytes of the program when it starts, with what the loader writes", async () => {
  const file = join(folder, "target.bin");
  const { out } = await gander("bytes", WRITES, "give_target", "--output", file, "--json");
  expect(JSON.parse(out).answer).toEqual([{ file, address: "0x1300", size: 11, inFile: 11, notes: [] }]);
  expect((await Bun.file(file).bytes()).toHex()).toBe("48b82013000000000000c3");
});

test("it says what is not in the file: an address that only the loader knows, and what is after the memory", async () => {
  const outside = await gander("bytes", WRITES, "take_outside", "--output", join(folder, "outside.bin"));
  expect(outside.out).toContain("the loader also writes at 1 place of them, and gander does not know what: the first one is 0x130d");
  const file = join(folder, "zeros.bin");
  const [{ size, inFile, notes }] = JSON.parse((await gander("bytes", join(FIXTURES, "debugger/network"), ".bss", "1000000", "--output", file, "--json")).out).answer;
  expect(notes[0]).toBe(`the memory ends after ${size} of the 1000000 bytes`);
  expect(Bun.file(file).size).toBe(size);
  expect(inFile).toBeLessThan(size); // the others are zeros of the system
});

test("a file that gander cannot write is an error, and the program is never the file to write", async () => {
  const nowhere = await gander("bytes", WRITES, "give_target", "--output", join(folder, "missing/out"));
  expect(nowhere).toMatchObject({ code: 1, error: expect.stringContaining("gander cannot write") });
  const program = join(folder, "program");
  await copyFile(WRITES, program);
  await link(program, join(folder, "same"));
  for (const args of [["bytes", program, "give_target", "--output", join(folder, "same")], ["bytes", program, "give_target", "--output", `${folder}/./program`], ["run", program, "--output", program], ["run", program, "--record", program], ["run", program, "--get", `/tmp/out=${program}`], ["run", program, "--read", `rsp:8=${program}`]]) {
    expect(await gander(...args)).toMatchObject({ code: 1, error: expect.stringContaining("is the program, and gander never changes it") });
  }
  expect(await Bun.file(program).bytes()).toEqual(await Bun.file(WRITES).bytes());
});

test("the output can be a pipe", async () => {
  const file = join(folder, "piped.bin");
  // Bun gives a socket to its programs, and Linux cannot open one as a file. The shell makes a pipe.
  await Bun.spawn(["sh", "-c", '"$0" "$1" bytes "$2" give_target --output /dev/stdout | cat > "$3"', process.execPath, join(import.meta.dir, "../main.ts"), WRITES, file], { env: { ...process.env, XDG_CACHE_HOME: folder, XDG_DATA_HOME: folder } }).exited;
  expect((await Bun.file(file).bytes()).toHex()).toStartWith("48b82013000000000000c3");
});

test("the memory goes on in the next mapping, when it starts where one ends", async () => {
  const core = join(folder, "core");
  await Bun.write(core, Bun.gunzipSync(await Bun.file(join(FIXTURES, "core/program.core.gz")).bytes()));
  const file = join(folder, "both.bin");
  const [saved, shown] = await Promise.all([gander("bytes", core, "0x78da2f325ff0", "32", "--output", file, "--json"), gander("bytes", core, "0x78da2f325ff0", "32", "--json")]);
  expect(JSON.parse(saved.out).answer).toMatchObject([{ size: 32, notes: [] }]);
  expect((await Bun.file(file).bytes()).toHex()).toBe(JSON.parse(shown.out).answer.map(({ bytes }: { bytes: string }) => bytes).join(""));
});
