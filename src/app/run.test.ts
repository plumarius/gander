import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { hasImage } from "../debugger/qemu/startQemu.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-run-"));
afterAll(() => rm(folder, { recursive: true }));
const FIXTURES = join(import.meta.dir, "../../tests/fixtures");

async function gander(...args: string[]) {
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "main.ts"), ...args], {
    env: { ...process.env, XDG_CACHE_HOME: folder, XDG_DATA_HOME: folder }, stdout: "pipe", stderr: "pipe",
  });
  const [out, error] = await Promise.all([text(run.stdout), text(run.stderr)]);
  return { out, error };
}

test.skipIf(!(await hasImage()))("a place in a library is after its name, and a place of an import is in its library", async () => {
  const returns = join(FIXTURES, "debugger/returns");
  const stopAt = async (at: string) => (await gander("run", returns, "--at", at, "--stops", "1"));
  const placeOf = ({ out }: { out: string }) => /^ {2}__libc_start_main\S* +(0x[0-9a-f]+)$/m.exec(out)?.[1];
  const [start, later] = await Promise.all([stopAt("libc:__libc_start_main"), stopAt("__libc_start_main+0x4")]);
  expect(BigInt(placeOf(later)!)).toBe(BigInt(placeOf(start)!) + 4n);
  const [number, outside] = await Promise.all([stopAt(`libc:${placeOf(later)}`), stopAt("libc:0xfffffff0")]);
  expect(placeOf(number)).toBe(placeOf(later));
  expect(outside.error).toContain("libc.so.6 has nothing at 0xfffffff0");
}, 180_000);

test.skipIf(!(await hasImage()))("a function with two stubs is one place, and one of them is enough to get to it", async () => {
  const chosen = join(FIXTURES, "debugger/chosen");
  const run = async (...args: string[]) => (JSON.parse((await gander("run", chosen, "--at", "first", ...args, "--json")).out) as { answer: { stopped: string; notes: string[] }[] }).answer;
  const [all, one] = await Promise.all([run("--stops", "9"), run("--stops", "1")]);
  expect(all.map(({ stopped, notes }) => ({ stopped, notes }))).toEqual([{ stopped: "it got to first", notes: [] }, { stopped: "it ended with 6", notes: [] }]);
  expect(one).toMatchObject([{ stopped: "it got to first", notes: ["gander ended it at stop 1. --stops gives it more"] }]);
}, 180_000);
