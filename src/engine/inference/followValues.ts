import type { CodeFunction } from "../discovery/function.ts";
import type { OpenImage } from "../openImage.ts";
import { findCalled } from "./called.ts";
import { Follower } from "./follower.ts";
import { findSharedStack } from "./sharedStack.ts";
import type { ValueFlow } from "./valueFlow.ts";

/** Follows the values of a function through registers and the stack, on all its paths. */
export function followValues(open: OpenImage, entry: CodeFunction): ValueFlow {
  const { flow, called } = followCalls(open, entry);
  // What a call takes and gives back depends on the function that it calls.
  const known = new Map(called.entries().flatMap(([from, { targets, canChange }]) => (targets.length === 1 && !canChange ? [[from, { from, to: targets[0]! }] as const] : [])));
  return { ...(known.size === 0 ? flow : new Follower(open, entry, entry.calls.map((call) => known.get(call.from) ?? call)).run()), called };
}

/** Only what the calls and jumps without an address reach, which is faster. `flow` does not know them. */
export function followCalls(open: OpenImage, entry: CodeFunction): { flow: Omit<ValueFlow, "called">; called: ValueFlow["called"] } {
  const flow = new Follower(open, entry, entry.calls).run();
  const possible = findCalled(open, flow, entry);
  // For a type, the value that the code stored before says enough. To name a function, it must still be there.
  return { flow, called: possible.size === 0 ? possible : findCalled(open, new Follower(open, entry, entry.calls, findSharedStack(flow.steps)).run(), entry) };
}
