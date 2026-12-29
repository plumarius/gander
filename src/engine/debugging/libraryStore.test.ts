import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LibraryStore } from "./libraryStore.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));

test("two runs can keep the same library at the same moment", async () => {
  const library = { path: "/lib/libc.so.6", buildId: "beef" };
  const bytes = new Uint8Array(2 ** 20).fill(7);
  const files = await Promise.all(Array.from({ length: 8 }, () => new LibraryStore(folder).keep(library, bytes)));
  expect(new Set(files)).toEqual(new Set([join(folder, "beef", "libc.so.6")]));
  expect(await Bun.file(files[0]!).bytes()).toEqual(bytes);
  expect(await readdir(join(folder, "beef"))).toEqual(["libc.so.6"]);
});
