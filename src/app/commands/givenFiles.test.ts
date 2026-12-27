import { afterAll, expect, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { hasFolder, whyNotGiven } from "./givenFiles.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));
const APP = join(import.meta.dir, "../../../tests/fixtures/emulation/app");
const CRASH = join(import.meta.dir, "../../../tests/fixtures/debugger/crash");

/** The notes of the last stop. */
const run = async (program: string, ...options: string[]) => JSON.parse(await Bun.$`${process.execPath} ${join(import.meta.dir, "../main.ts")} run ${program} --stdin /dev/null --seconds 40 ${options} --json`.env({ ...process.env, XDG_CACHE_HOME: folder, XDG_DATA_HOME: folder }).quiet().text()).answer.at(-1).notes;

test("a program can get a file or /dev/null, and not a folder or a device without an end", async () => {
  const [file, none, missing, directory, endless] = await Promise.all([import.meta.path, "/dev/null", join(folder, "missing"), folder, "/dev/zero"].map(whyNotGiven));
  expect([file, none, missing]).toEqual([null, null, `there is no file ${join(folder, "missing")}`]);
  expect(directory).toContain("is a folder");
  expect(endless).toContain("can have no end");
});

test("the files of a project are not folders for the libraries", async () => {
  expect(await Promise.all([hasFolder([]), hasFolder([import.meta.path, join(folder, "missing")]), hasFolder([import.meta.path, folder])])).toEqual([false, false, true]);
});

test.skipIf(!(await hasImage()))("run takes /dev/null, and says when the folder of --libraries did not help", async () => {
  const [without, withFolder] = await Promise.all([run(CRASH), run(CRASH, "--libraries", folder)]);
  expect(without).toEqual([]);
  expect(withFolder).toEqual([expect.stringMatching(/^no folder of --libraries has \/lib64\/ld-linux-x86-64\.so\.2/)]);
}, 180_000);

test.skipIf(!(await hasImage()))("run gives the program the libraries of a folder without a libc", async () => {
  await Promise.all(["app", "libshapes.so", "libbase.so.1"].map((name) => cp(join(dirname(APP), name), join(folder, "apart", name === "app" ? name : `inner/${name}`))));
  expect(await run(join(folder, "apart/app"), "--libraries", join(folder, "apart/inner"))).toEqual([expect.stringMatching(/ran with the libc of Debian and these libraries of the folder: libshapes\.so, libbase\.so\.1$/)]);
}, 180_000);
