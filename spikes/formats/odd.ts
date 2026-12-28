// PROTOTYPE. Where the functions without real code of a PE are.
import { openDecoder } from "../../src/decoder/index.ts";
import { analyzeImage } from "../../src/engine/index.ts";
import { readDebugInfo } from "../../src/loaders/index.ts";
import { asCallFrames } from "./common.ts";
import { loadPe } from "./pe.ts";
const { image, bytes, unwind } = loadPe(await Bun.file(process.argv[2]!).bytes());
const open = analyzeImage(await openDecoder(), { ...image, frames: asCallFrames(unwind) } as never, await readDebugInfo(image, bytes), bytes);
const sections = new Map<string, [number, number]>();
for (const f of open.functions) if (f.kind === "code") {
  const name = image.sections.find((s) => f.address >= s.address! && f.address < s.address! + s.size)!.name;
  const count = sections.get(name) ?? [0, 0]; sections.set(name, count); count[0]++;
  if (open.code.block(open.code.positionOf(f.address)!)[0]!.flow.kind === "invalid") count[1]++;
}
console.log("section: functions, and those that start with bytes that are not an instruction", Object.fromEntries(sections));
for (const s of image.sections) console.log(s.name, s.address!.toString(16), s.size.toString(), s.hasCode ? "code" : "");
