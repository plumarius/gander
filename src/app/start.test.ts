import { expect, test } from "bun:test";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { startEmulator } from "../emulator/index.ts";

const SHAPES = join(import.meta.dir, "../../tests/fixtures/elf/shapes.so");
const channel = startEmulator();
const isBuilt = !("problem" in channel);
if (isBuilt) channel.close();

/** Started as `bun link` does it, in a folder with these files. */
async function ganderNextTo(files: Record<string, string>, ...args: string[]) {
  await using made = await mkdtempDisposable(join(tmpdir(), "gander-start-"));
  for (const [name, content] of Object.entries(files)) await writeFile(join(made.path, name), content);
  const run = Bun.spawn([join(import.meta.dir, "main.ts"), ...args], {
    cwd: made.path, env: { ...process.env, XDG_CACHE_HOME: made.path, XDG_DATA_HOME: made.path }, stdout: "pipe", stderr: "pipe",
  });
  const [out, error] = await Promise.all([text(run.stdout), text(run.stderr)]);
  return { out, error };
}

test("gander never runs code of the current folder, which can have files that nobody trusts", async () => {
  const { out, error } = await ganderNextTo({ "bunfig.toml": 'preload = ["./bad.ts"]', "bad.ts": 'console.log("the folder ran code")' }, "info", SHAPES);
  expect(out + error).not.toContain("the folder ran code");
  expect(out).toContain("x86-64");
});

test.skipIf(!isBuilt)("the .env of the current folder does not choose the emulator", async () => {
  const { out } = await ganderNextTo({ ".env": "GANDER_EMULATOR=/nothing" }, "emulate", SHAPES, "shapes::Square::area", "{u32:5}");
  expect(out).toContain("25");
});
