// PROTOTYPE. bun spikes/formats/changes.ts <old> <its names> <new> <its names> [with-names]: compares two PE files, and checks the pairs with the PDBs.
// @ts-nocheck It needs engine.patch, which is not applied in the repo.
import { openDecoder } from "../../src/decoder/index.ts";
import { spikeBehavior } from "../../src/engine/discovery/behavior.ts";
import { spikeChanged } from "../../src/engine/discovery/values.ts";
import { analyzeImage } from "../../src/engine/index.ts";
import { spikeConvention } from "../../src/engine/inference/convention.ts";
import { compareVersions } from "../../src/engine/versions/compareVersions.ts";
import { pairVersions } from "../../src/engine/versions/pairVersions.ts";
import { readDebugInfo } from "../../src/loaders/index.ts";
import { asCallFrames } from "./common.ts";
import { loadPe } from "./pe.ts";
import { CHANGED, maskOf, WINDOWS } from "./windows.ts";
spikeConvention(WINDOWS); spikeChanged(maskOf(CHANGED)); spikeBehavior(maskOf([1, 2, 4, 8, 9]), maskOf([3, 5, 6, 7, 12, 13, 14, 15]));
const [oldPath, oldNames, newPath, newNames, option] = process.argv.slice(2);
const decoder = await openDecoder();
async function open(path, namesPath) {
  const { image, bytes, unwind } = loadPe(await Bun.file(path).bytes());
  const names = new Map();
  for (const line of (await Bun.file(namesPath).text()).trim().split("\n")) { const space = line.indexOf(" "), at = BigInt(line.slice(0, space)); names.set(at, [...(names.get(at) ?? []), line.slice(space + 1)]); }
  const symbols = option ? [...names].flatMap(([address, all]) => all.map((name) => ({ name, sourceName: name, address, size: 0n, kind: "function", binding: "global", isHidden: false, table: "static", version: null }))) : image.symbols;
  return { names, image: analyzeImage(decoder, { ...image, symbols, frames: asCallFrames(unwind) }, await readDebugInfo(image, bytes), bytes) };
}
const [one, other] = [await open(oldPath, oldNames), await open(newPath, newNames)];
const started = performance.now();
const matches = pairVersions(one.image, other.image);
// A name that is once in each file says the right pair. Many names at one address: the linker joined equal functions.
const placesOf = (names) => { const places = new Map(); for (const [at, all] of names) for (const name of all) places.set(name, [...(places.get(name) ?? []), at]); return places; };
const [before, after] = [placesOf(one.names), placesOf(other.names)];
const result = { right: 0, wrong: 0, missed: 0 }, byReason = {}, examples = [];
for (const [name, [at, more]] of before) {
  const [to, second] = after.get(name) ?? [];
  if (more !== undefined || to === undefined || second !== undefined || one.names.get(at).length > 1 || other.names.get(to).length > 1) continue;
  const found = matches.functions.get(at);
  const kind = !found ? "missed" : found.to === to ? "right" : "wrong";
  result[kind]++;
  const reason = found?.why ?? "none"; (byReason[reason] ??= { right: 0, wrong: 0, missed: 0 })[kind]++;
  if (kind === "wrong" && examples.length < 5) examples.push(`${name} -> ${other.names.get(found.to)?.[0]} (${found.why})`);
}
const changes = compareVersions(one.image, other.image, matches);
const count = {}; for (const each of changes) { const key = `${each.kind} ${each.from === null ? "new" : each.to === null ? "gone" : "changed"}`; count[key] = (count[key] ?? 0) + 1; }
const functions = changes.filter((each) => each.kind === "function" && each.from !== null && each.to !== null);
console.log(JSON.stringify({ functions: [[...one.image.functions].length, [...other.image.functions].length], ms: Math.round(performance.now() - started), pairs: result, byReason, count, withNewCheck: functions.filter(({ what }) => what.checks.length > 0).length, examples }, null, 1));
console.log(functions.filter(({ what }) => what.checks.length > 0).slice(0, 8).map((f) => `${one.names.get(f.from)?.[0] ?? f.from.toString(16)}: ${f.same}/${f.count} +${f.added} checks ${f.what.checks.slice(0, 2).join(", ")}`).join("\n"));
