import { availableParallelism } from "node:os";
import { join } from "node:path";
import { openDecoder } from "../../src/decoder/index.ts";
import { analyzeImage, describeEmulation, Emulation, type OpenImage } from "../../src/engine/index.ts";
import { loadImage, readDebugInfo } from "../../src/loaders/index.ts";

/** What one function printed on a real Linux, and here. `stopped`: why it did not end here. */
export interface Compared { name: string; lines: number; different: readonly { real: string; ours: string }[]; stopped: string | null }

const SECONDS = 60;

/** `folder`: what build.sh made. */
export async function compareAll(folder: string, isWanted: (name: string) => boolean): Promise<Compared[]> {
  const bytes = await Bun.file(join(folder, "cases")).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  const open = analyzeImage(await openDecoder(), loaded.image, await readDebugInfo(loaded.image, bytes), bytes);
  const names = (await Bun.file(join(folder, "names")).text()).trim().split("\n").filter(isWanted);
  const compared: Compared[] = [];
  const left = [...names];
  await Promise.all(Array.from({ length: Math.max(2, availableParallelism() - 4) }, async () => {
    for (let name = left.pop(); name; name = left.pop()) compared.push(await compare(open, name, await Bun.file(join(folder, "real", name)).bytes()));
  }));
  return compared.sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name));
}

async function compare(open: OpenImage, name: string, real: Uint8Array): Promise<Compared> {
  const start = open.names.find(`run_${name}`)[0]!;
  const emulation = await Emulation.start(open, start, []);
  if ("problem" in emulation) throw new Error(emulation.problem);
  try {
    await emulation.run(SECONDS);
    const { stopped } = await describeEmulation(open, start, emulation);
    const [ofReal, ofOurs] = [real, await emulation.target.emulator.output()].map((bytes) => Buffer.from(bytes).toString("latin1").split("\n")) as [string[], string[]];
    const [missing, added] = [without(ofReal, ofOurs), without(ofOurs, ofReal)];
    const different = Array.from({ length: Math.max(missing.length, added.length) }, (_, i) => ({ real: missing[i] ?? "(nothing)", ours: added[i] ?? "(nothing)" }));
    return { name, lines: ofReal.length, different, stopped: stopped === "it returned" ? null : stopped };
  } finally {
    emulation.target.close();
  }
}

/** The lines that the other list does not have. Each line says its case, so their order does not matter, and one line more does not make all the next ones different. */
function without(lines: readonly string[], others: readonly string[]): string[] {
  const left = new Map<string, number>();
  for (const line of others) left.set(line, (left.get(line) ?? 0) + 1);
  return lines.filter((line) => {
    const count = left.get(line) ?? 0;
    if (count > 0) left.set(line, count - 1);
    return count === 0;
  });
}
