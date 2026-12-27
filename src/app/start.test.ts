import { expect, test } from "bun:test";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";

// Started as `bun link` does it.
test("gander never runs code of the current folder, which can have files that nobody trusts", async () => {
  await using made = await mkdtempDisposable(join(tmpdir(), "gander-start-"));
  const hostile = made.path;
  await writeFile(join(hostile, "bunfig.toml"), 'preload = ["./bad.ts"]');
  await writeFile(join(hostile, "bad.ts"), 'console.log("the folder ran code")');
  await writeFile(join(hostile, ".env"), "GANDER_EMULATOR=/nothing");
  const run = Bun.spawn([join(import.meta.dir, "main.ts"), "emulate", join(import.meta.dir, "../../tests/fixtures/elf/shapes.so"), "shapes::Square::area", "{u32:5}"], {
    cwd: hostile, env: { ...process.env, XDG_CACHE_HOME: hostile, XDG_DATA_HOME: hostile }, stdout: "pipe", stderr: "pipe",
  });
  const [out, error] = await Promise.all([text(run.stdout), text(run.stderr)]);
  expect(out + error).not.toContain("the folder ran code");
  expect(out).toContain("25"); // the .env would take the emulator away
});
