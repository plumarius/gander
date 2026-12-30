import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { STORES, WRITES } from "../../debugger/testServer.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));
const hasQemu = await hasImage();

async function run(...args: string[]) {
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "../main.ts"), "run", ...args], { env: { ...process.env, XDG_CACHE_HOME: folder, XDG_DATA_HOME: folder }, stdout: "pipe", stderr: "pipe" });
  const [out, error, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  return { out, error, code };
}

test("a file for the memory needs one stop, because the next one would write over it", async () => {
  expect(await run(WRITES, "--at", "main", "--read", `rsp:8=${join(folder, "never")}`)).toMatchObject({ code: 1, error: expect.stringContaining("--read with a file needs --stops 1") });
});

test.skipIf(!hasQemu)("a file gets more memory than the screen, and only what the process has", async () => {
  const [large, end, shown] = ["large.bin", "end.bin", "shown"].map((name) => join(folder, name));
  const { out } = await run(WRITES, "--at", "main", "--stops", "1", "--read", `0x400000:0x1000=${large}`, "--read", `rsp:0x100000=${end}`, "--read", "0x400000:4", "--read", `rsp:8=${folder}`, "--read", `0x10:8=${shown}`, "--json");
  const [first, second, screen, wrong, nothing] = JSON.parse(out).answer[0].memory;
  expect(first).toEqual({ read: "0x400000", address: "0x400000", file: large, size: 0x1000, problem: null });
  expect((await Bun.file(large!).bytes()).slice(0, 4).toHex()).toBe("7f454c46");
  expect(screen).toMatchObject({ bytes: "7f454c46" });
  expect(second.size).toBeGreaterThan(4096);
  expect(Bun.file(end!).size).toBe(second.size);
  expect(wrong.problem).toContain("gander cannot write");
  expect(nothing.problem).toBe("the process does not have these bytes");
  expect(await Bun.file(shown!).exists()).toBe(false);
}, 180_000);

test.skipIf(!hasQemu)("a program that ends before the place leaves no file, and says it", async () => {
  const file = join(folder, "ended.bin");
  const { out } = await run(STORES, "--at", "_start", "--if", "hit==9", "--stops", "1", "--read", `rdi:8=${file}`);
  expect(out).toContain(`there was no memory to read at this stop, so gander did not write ${file}`);
  expect(await Bun.file(file).exists()).toBe(false);
}, 180_000);
