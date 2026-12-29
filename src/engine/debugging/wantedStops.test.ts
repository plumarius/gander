import { expect, test } from "bun:test";
import type { Stop, Target } from "../../debugger/index.ts";
import { parseCondition } from "./condition.ts";
import { WantedStops } from "./wantedStops.ts";

const BREAKPOINT: Stop = { reason: { kind: "breakpoint" }, checked: null, steps: null, thread: "1", place: null };

/** A target that says whether it can check a condition, and the stops that it was told to check. */
function wantedStops(canCheck: boolean) {
  const given: (number | null)[] = [];
  const target = { stopWhen: async (condition: { hits: number } | null) => { given.push(condition && condition.hits); return canCheck; } } as unknown as Target;
  const wanted = new WantedStops(target);
  wanted.condition = parseCondition("hit==3", { find: () => ({ problem: "" }), sizeAt: () => null, has: () => false }) as typeof wanted.condition;
  return { given, wanted };
}

test("gander checks each stop when the target cannot, and asks it only once", async () => {
  const { given, wanted } = wantedStops(false);
  const found: boolean[] = [];
  for (let stop = 0; stop < 4; stop++) {
    await wanted.giveCondition(false);
    wanted.stopped(BREAKPOINT);
    found.push(await wanted.has(BREAKPOINT.reason, async () => new Map()));
  }
  expect([found, wanted.skipped, given]).toEqual([[false, false, true, false], 3, [0]]);
});

test("the target gets the condition again only when its count is another one", async () => {
  const { given, wanted } = wantedStops(true);
  await wanted.giveCondition(false);
  const atThree: Stop = { ...BREAKPOINT, checked: { leftOut: 2, unread: 0, hits: 3, hit: 3 } };
  wanted.stopped(atThree);
  expect([await wanted.has(atThree.reason, async () => new Map()), wanted.hit, wanted.skipped]).toEqual([true, 3, 2]);
  await wanted.giveCondition(false);
  expect(given).toEqual([0]);
  const writes: Stop = { ...BREAKPOINT, reason: { kind: "writes" } as Stop["reason"], checked: { leftOut: 0, unread: 0, hits: 3, hit: null } };
  wanted.stopped(writes); // only gander sees it
  expect([await wanted.has(writes.reason, async () => new Map()), wanted.hit]).toEqual([false, 4]);
  await wanted.giveCondition(false);
  await wanted.giveCondition(true);
  expect(given).toEqual([0, 4, null]);
});
