import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { analyzeImage } from "../openImage.ts";
import { followValues } from "./followValues.ts";
import { inOrderOfRun } from "./graph.ts";
import { offsetOf } from "./node.ts";
import { stackRuleAt } from "./stackRule.ts";
import { RSP } from "./state.ts";

const decoder = await openDecoder();

/** What lld adds to look for a delayed import. It ends with `jmp rax`, and for Windows that is not the end of a function. */
const LATE = 0x1800011a2n;

/** Where gander says something else than the rules of the file, or nothing. */
async function differences(name: string): Promise<{ compared: number; different: string[] }> {
  const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures", name)).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  const open = analyzeImage(decoder, loaded.image, await readDebugInfo(loaded.image, bytes), bytes);
  let compared = 0;
  const different = [...open.functions].flatMap((entry) => {
    // The rules of `_start` leave out its `pop rsi`.
    if (entry.kind !== "code" || entry.address === open.image.entry || entry.address === LATE) return [];
    return [...followValues(open, entry).steps].flatMap(([at, { stack, frame }]) => {
      const rule = stackRuleAt(open.unwindInfo, at);
      if (!rule) return [];
      compared++;
      const found = offsetOf(rule.register === RSP ? stack : frame);
      return found === rule.offset ? [] : [`${open.names.ofFunction(entry.address)} 0x${at.toString(16)}: ${found}`];
    });
  });
  return { compared, different };
}

test("the stack is where the file says, also in loops and after an exception", async () => {
  for (const name of ["elf/switches.so", "elf/shapes.so", "elf/crash-asan", "elf/records", "pe/library.dll"]) {
    const { compared, different } = await differences(name);
    expect(compared).toBeGreaterThan(10);
    expect(different).toEqual([]);
  }
});

test("a block comes after the ones that go to it, also when its address is before", () => {
  // 0 jumps to the condition of the loop in 2, and 1 is its body. Nothing goes to 4, and 5 and 6 only go to each other.
  const before = [[], [2], [0, 1], [2, 4], [], [6], [5]];
  const blocks = before.map((from, i) => ({ first: BigInt(i) as never, instructions: [], before: from, throwing: [] }));
  const order = inOrderOfRun(blocks, 0n as never);
  expect(order.toSorted()).toEqual([0, 1, 2, 3, 4, 5, 6]);
  expect([order.indexOf(0) < order.indexOf(2), order.indexOf(2) < order.indexOf(1), order.indexOf(4) < order.indexOf(3)]).toEqual([true, true, true]);
});
