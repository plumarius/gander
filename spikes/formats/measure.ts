// PROTOTYPE. bun spikes/formats/measure.ts <file> [linux] [no-unwind] [names=<file with one hex address per line>]
// @ts-nocheck It needs engine.patch, which is not applied in the repo.
import { openDecoder } from "../../src/decoder/index.ts";
import { spikeBehavior } from "../../src/engine/discovery/behavior.ts";
import { spikeChanged } from "../../src/engine/discovery/values.ts";
import { analyzeImage } from "../../src/engine/index.ts";
import { spikeConvention } from "../../src/engine/inference/convention.ts";
import { followValues } from "../../src/engine/inference/followValues.ts";
import { offsetOf } from "../../src/engine/inference/node.ts";
import { nameOfRegister } from "../../src/engine/inference/variables.ts";
import { isUsed } from "../../src/engine/spread/parameters.ts";
import { readDebugInfo } from "../../src/loaders/index.ts";
import { asCallFrames } from "./common.ts";
import { loadMacho } from "./macho.ts";
import { loadPe } from "./pe.ts";
import { CHANGED, maskOf, WINDOWS } from "./windows.ts";

const [path, ...options] = process.argv.slice(2);
const bytes = await Bun.file(path!).bytes();
const isPe = bytes[0] === 0x4d && bytes[1] === 0x5a;
const loaded = isPe ? loadPe(bytes) : loadMacho(bytes);
const { image, unwind, misfits, notes } = loaded;
if (isPe && !options.includes("linux")) {
  spikeConvention(WINDOWS);
  spikeChanged(maskOf(CHANGED));
  spikeBehavior(maskOf([1, 2, 4, 8, 9]), maskOf([3, 5, 6, 7, 12, 13, 14, 15]));
}
const strip = options.includes("no-unwind");
const NONE = { at: () => null, startOf: () => null };
const given = { ...image, ...(strip ? { functionHints: image.functionHints.filter(({ origin }) => origin === "entry"), codeExtents: [] } : {}), frames: strip || options.includes("no-rules") ? NONE : asCallFrames(unwind) };
const started = performance.now();
const open = analyzeImage(await openDecoder(), given as never, await readDebugInfo(image, loaded.bytes), loaded.bytes);
const functions = [...open.functions];
const code = functions.filter((each) => each.kind === "code");
const out: Record<string, unknown> = { file: path!.split("/").slice(-2).join("/"), ms: Math.round(performance.now() - started), functions: functions.length, stubs: functions.length - code.length, notes, misfits: Object.fromEntries(misfits) };

const real = options.find((each) => each.startsWith("names="));
if (real) {
  const wanted = new Set((await Bun.file(real.slice(6)).text()).trim().split("\n").map((line) => BigInt(line)));
  const found = new Set<bigint>(functions.map(({ address }) => address));
  const missed = [...wanted].filter((each) => !found.has(each));
  const extra = [...found].filter((each) => !wanted.has(each));
  out.starts = { real: wanted.size, found: wanted.size - missed.length, missed: missed.length, extra: extra.length, extraThatAreParts: extra.filter((each) => unwind.partOf.has(each as never)).length, missedAt: missed.slice(0, 8).map((n) => n.toString(16)), extraAt: extra.slice(0, 8).map((n) => n.toString(16)) };
}
const joined = [...unwind.partOf].filter(([part, start]) => { const position = open.code.positionOf(part); return position !== null && open.functions.realStart(start) === open.functions.startOf(part); });
if (unwind.partOf.size) out.parts = { inFile: unwind.partOf.size, joinedByEngine: joined.length };

const jumps = { switches: 0, unresolved: 0, where: [] as string[] };
for (const each of code) {
  jumps.switches += each.switches.length;
  for (const from of each.computedJumps ?? []) { jumps.unresolved++; if (jumps.where.length < 6) jumps.where.push(from.toString(16)); }
}
out.jumps = jumps;

// Does the stack that the engine follows agree with the file?
const stack = { right: 0, wrong: 0, unknown: 0, otherRegister: 0, wrongAt: [] as string[], wrongBefore: {} as Record<string, number> };
const parameters: Record<string, number> = {};
const every = Math.max(1, Math.ceil(code.length / 1500));
for (const entry of code.filter((_, i) => i % every === 0)) {
  const flow = followValues(open, entry);
  if (flow.start.length === 0) { (out.noStart ??= []) && (out.noStart as string[]).push(entry.address.toString(16)); continue; }
  const convention = isPe && !options.includes("linux") ? WINDOWS.arguments : [7, 6, 2, 1, 8, 9];
  const used = convention.filter((register) => isUsed(flow, convention, register));
  for (const register of used) parameters[nameOfRegister(register)!] = (parameters[nameOfRegister(register)!] ?? 0) + 1;
  for (const [address, step] of flow.steps) {
    const rule = unwind.rule(address);
    if (!rule) continue;
    const node = rule.register === 7 ? step.stack : rule.register === 6 ? step.frame : null;
    const found = node && offsetOf(node);
    if (!node) stack.otherRegister++;
    else if (found === null) stack.unknown++;
    else if (found === 8 - Number(rule.offset)) stack.right++;
    else {
      stack.wrong++;
      const { mnemonic } = open.code.text(open.code.positionOf(address)!);
      stack.wrongBefore[mnemonic] = (stack.wrongBefore[mnemonic] ?? 0) + 1;
      if (stack.wrongAt.length < 6) stack.wrongAt.push(`${address.toString(16)} file ${8 - Number(rule.offset)} engine ${found}`);
    }
  }
}
out.stack = stack;
out.parameters = parameters;
console.log(JSON.stringify(out, (_, value) => (typeof value === "bigint" ? `0x${value.toString(16)}` : value), 1));
