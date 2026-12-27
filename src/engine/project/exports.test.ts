import { expect, test } from "bun:test";
import { join } from "node:path";
import { loadImage } from "../../loaders/index.ts";
import { Exports } from "./exports.ts";

const LIBRARY = join(import.meta.dir, "../../../tests/fixtures/elf/project/libgreet.so.1");

test("an import without a version gets the first one, as in glibc", async () => {
  const loaded = loadImage(await Bun.file(LIBRARY).bytes());
  if (loaded.kind === "unsupported") throw new Error(loaded.reason);
  const found = new Exports(loaded.image).find({ name: "greet", from: { kind: "any" } });
  expect(found).toMatchObject({ address: 0x1400n, version: { name: "GREET_1", isDefault: false } });
});
