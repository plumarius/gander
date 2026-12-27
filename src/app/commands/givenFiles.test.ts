import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { hasFolder, whyNotGiven } from "./givenFiles.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));
const CRASH = join(import.meta.dir, "../../../tests/fixtures/debugger/crash");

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
  const run = async (...options: string[]) => JSON.parse(await Bun.$`${process.execPath} ${join(import.meta.dir, "../main.ts")} run ${CRASH} --stdin /dev/null --seconds 40 ${options} --json`.env({ ...process.env, XDG_CACHE_HOME: folder, XDG_DATA_HOME: folder }).quiet().text()).answer.at(-1).notes;
  const [without, withFolder] = await Promise.all([run(), run("--libraries", folder)]);
  expect(without).toEqual([]);
  expect(withFolder).toEqual([expect.stringMatching(/^no folder of --libraries has \/lib64\/ld-linux-x86-64\.so\.2/)]);
}, 180_000);
