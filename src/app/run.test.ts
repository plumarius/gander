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
  const [all, one, two] = await Promise.all([run("--stops", "9"), run("--stops", "1"), run("--stops", "2")]);
  expect(all.map(({ stopped, notes }) => ({ stopped, notes }))).toEqual([{ stopped: "it got to first", notes: [] }, { stopped: "it ended with 6", notes: [] }]);
  expect(one).toMatchObject([{ stopped: "it got to first", notes: ["gander ended it at stop 1. --stops gives it more"] }]);
  expect(two).toEqual(all); // the program ended by itself
}, 180_000);

test.skipIf(!(await hasImage()))("a stop at a function with many versions is in the one that runs, by its name and by a pointer", async () => {
  const run = async (file: string, ...args: string[]) => (JSON.parse((await gander("run", join(FIXTURES, "debugger", file), ...args, "--json")).out) as { answer: { stopped: string; registers: { name: string; value: string }[]; notes: string[] }[] }).answer;
  const [copies, old, later] = await Promise.all([run("copies", "--at", "memcpy", "--if", "rdx>0x1000"), run("copies-old", "--at", "memcpy", "--if", "rdx>0x1000"), run("copies", "--at", "libc:memcpy+0x3", "--if", "rdx>0x1000", "--stops", "1")]);
  const valuesOf = (stops: typeof copies, register: string) => stops.map(({ stopped, registers }) => [stopped, registers.find(({ name }) => name === register)?.value]);
  expect(valuesOf(copies, "rdx")).toEqual([["it got to memcpy", "0x2000"], ["it got to memcpy", "0x3000"], ["it ended with 0", undefined]]);
  expect(copies.map(({ notes }) => notes)).toEqual([[], [], [expect.stringMatching(/^--if left out \d+ stops/), "libc.so.6 runs memmove with the same code, so a stop at memcpy can be a call to memmove"]]);
  expect(valuesOf(old, "rdx")).toEqual(valuesOf(copies, "rdx"));
  expect(valuesOf(later, "rdx")).toEqual([["it got to libc:memcpy+0x3", "0x2000"]]);
}, 180_000);

test.skipIf(!(await hasImage()))("a function that the kernel gives has no place in libc", async () => {
  const { error } = await gander("run", join(FIXTURES, "debugger/copies"), "--at", "libc:time");
  expect(error).toContain("the kernel gives time to the process, and no file has its code. Stop where the program calls it");
}, 180_000);
