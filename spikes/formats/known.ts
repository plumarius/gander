// PROTOTYPE. bun spikes/formats/known.ts <mingw.exe> <address of .text>: the registers that functions of a known source read, with both conventions.
import { openDecoder } from "../../src/decoder/index.ts";
import { analyzeImage } from "../../src/engine/index.ts";
import { followValues } from "../../src/engine/inference/followValues.ts";
import { nameOfRegister } from "../../src/engine/inference/variables.ts";
import { isUsed } from "../../src/engine/spread/parameters.ts";
import { readDebugInfo } from "../../src/loaders/index.ts";
import { asCallFrames } from "./common.ts";
import { loadPe } from "./pe.ts";
import { WINDOWS } from "./windows.ts";
const { image, bytes, unwind } = loadPe(await Bun.file(process.argv[2]!).bytes());
const open = analyzeImage(await openDecoder(), { ...image, frames: asCallFrames(unwind) } as never, await readDebugInfo(image, bytes), bytes);
const text = image.sections.find(({ name }) => name === ".text")!.address!;
for (const [name, offset] of Object.entries({ mixed: 0, pair: 16, big: 32, many: 96, choose: 160, throws: 304, catches: 416 })) {
  const entry = open.functions.at((text + BigInt(offset)) as never);
  if (entry?.kind !== "code") { console.log(name, "not found"); continue; }
  const flow = followValues(open, entry);
  const read = (registers: readonly number[]) => registers.filter((r) => isUsed(flow, registers, r)).map((r) => nameOfRegister(r)).join(" ");
  console.log(name, "| windows:", read(WINDOWS.arguments), "| linux:", read([7, 6, 2, 1, 8, 9]), "| switches", entry.switches.map((s) => s.targets.length).join());
}
