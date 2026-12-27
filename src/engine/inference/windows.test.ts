import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { analyzeImage } from "../openImage.ts";
import { followValues } from "./followValues.ts";

const RCX = 1;
const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/pe/library.dll")).bytes();
const loaded = loadImage(bytes);
if (loaded.kind !== "loaded") throw new Error(loaded.reason);
const open = analyzeImage(await openDecoder(), loaded.image, await readDebugInfo(loaded.image, bytes), bytes);

function flowOf(name: string) {
  const entry = open.functions.at(open.names.find(name)[0]!);
  if (entry?.kind !== "code") throw new Error(`${name} has no code`);
  return followValues(open, entry);
}

test("the call that touches the pages of a large frame keeps the arguments, and other calls do not", () => {
  const large = flowOf("large"); // after the call: mov rbx, rcx; mov eax, [rbx + 8]
  expect([...large.steps.values()].find(({ instruction }) => instruction.operation.kind === "load")!.base).toBe(large.start[RCX]!);
  const again = flowOf("again");
  expect([...again.calls.values()].map(({ registers }) => registers[RCX] === again.start[RCX])).toEqual([true, false]);
});
