import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { analysisOf, analyzeImage, openImage, restoreAnalysis } from "../openImage.ts";
import { locate } from "../session/place.ts";
import { findUses } from "../uses/findUses.ts";
import { ANALYSIS_VERSION, readAnalysis, writeAnalysis } from "./analysisFile.ts";
import { readTexts, writeTexts } from "./textsFile.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));

const decoder = await openDecoder();
const FIXTURES = ["hello", "indexed", "network.so", "relocations-static", "shapes.so", "stored", "switches.so", "types.so", "values.so"];

async function read(name: string) {
  const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf", name)).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return [decoder, loaded.image, await readDebugInfo(loaded.image, bytes), bytes] as const;
}

test("a saved analysis gives the same as a new one", async () => {
  for (const name of FIXTURES) {
    const input = await read(name);
    const fresh = analyzeImage(...input);
    await writeAnalysis(folder, name, analysisOf(fresh)!);

    const restored = openImage(...input);
    restoreAnalysis(restored, readAnalysis(folder, name)!);
    for (const _ of restored.functions.discover()) throw new Error("there is nothing to discover");
    expect([...restored.functions]).toEqual([...fresh.functions]);
    expect(new Map(restored.functions.stubs())).toEqual(new Map(fresh.functions.stubs()));
    for (const { address } of fresh.functions) {
      expect(findUses(restored, locate(restored, address)!)).toEqual(findUses(fresh, locate(fresh, address)!));
    }
  }
  expect((await readdir(folder)).toSorted()).toEqual(FIXTURES.map((name) => `${name}.analysis`)); // nothing temporary is left
});

test("a file that is not a whole analysis of this version is not used", async () => {
  await writeAnalysis(folder, "good", analysisOf(analyzeImage(...await read("hello")))!);
  const good = await Bun.file(join(folder, "good.analysis")).bytes();
  const version = `"version":${ANALYSIS_VERSION}`;
  const lastDigit = Buffer.from(good).indexOf(version) + version.length - 1;
  const otherVersion = good.with(lastDigit, String((ANALYSIS_VERSION + 1) % 10).charCodeAt(0));
  for (const bytes of [good.subarray(0, 10), good.subarray(0, good.length - 8), good.with(0, 0), otherVersion]) {
    await Bun.write(join(folder, "bad.analysis"), bytes);
    expect(readAnalysis(folder, "bad")).toBeNull();
  }
  expect(readAnalysis(folder, "missing")).toBeNull();
});

test("a new result of the analysis has a new version", async () => {
  const hasher = new Bun.CryptoHasher("sha256");
  for (const name of FIXTURES) {
    for (const [part, values] of Object.entries(analysisOf(analyzeImage(...await read(name)))!)) hasher.update(`${name} ${part} ${values.join(" ")}\n`);
  }
  // When this fails, the saved analyses are old: change ANALYSIS_VERSION, and put both new values here.
  expect([ANALYSIS_VERSION, hasher.digest("hex").slice(0, 16)]).toEqual([29, "9e0bd80b1c22537f"]);
});

test("the texts in the code are the same after gander saves them", async () => {
  const { codeTexts } = analyzeImage(...await read("texts.so"));
  await writeTexts(folder, "texts", codeTexts.all());
  expect(readTexts(folder, "texts")).toEqual([...codeTexts.all()]);
  expect(readTexts(folder, "missing")).toBeNull();
});
