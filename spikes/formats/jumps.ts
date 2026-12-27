// PROTOTYPE. bun spikes/formats/jumps.ts <pe>: what comes before each computed jump that the engine does not resolve.
import { openDecoder } from "../../src/decoder/index.ts";
import { analyzeImage } from "../../src/engine/index.ts";
import { readDebugInfo } from "../../src/loaders/index.ts";
import { asCallFrames } from "./common.ts";
import { loadPe } from "./pe.ts";
const { image, bytes, unwind } = loadPe(await Bun.file(process.argv[2]!).bytes());
const open = analyzeImage(await openDecoder(), { ...image, frames: asCallFrames(unwind) } as never, await readDebugInfo(image, bytes), bytes);
for (const f of open.functions) if (f.kind === "code") for (const from of f.computedJumps) {
  const lines: string[] = [];
  let position = Math.max(open.code.positionOf(f.address)!, open.code.positionOf(from)! - 60);
  for (let guard = 0; position <= open.code.positionOf(from)! && guard < 40; guard++) { const one = open.code.block(position)[0]!; const t = open.code.text(position); lines.push(`${t.mnemonic} ${t.operands}`); position += one.size; }
  console.log(from.toString(16), "|", lines.slice(-7).join(" ; "));
}
