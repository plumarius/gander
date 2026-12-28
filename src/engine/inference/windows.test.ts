import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { analyzeImage, type OpenImage } from "../openImage.ts";
import { describeValues } from "./describeValues.ts";
import { followValues } from "./followValues.ts";
import { ParametersReader } from "./parametersRead.ts";

const RCX = 1;
const decoder = await openDecoder();
const library = await open("library.dll");
const shapes = await open("shapes.dll");
const emulate = await open("emulate.dll");
const exports = await open("exports.dll");

async function open(name: string): Promise<OpenImage> {
  const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/pe", name)).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return analyzeImage(decoder, loaded.image, await readDebugInfo(loaded.image, bytes), bytes);
}

function codeOf({ functions, names }: OpenImage, name: string) {
  const entry = functions.at(names.find(name)[0]!);
  if (entry?.kind !== "code") throw new Error(`${name} has no code`);
  return entry;
}

const flowOf = (name: string) => followValues(library, codeOf(library, name));
const callsIn = (open: OpenImage, name: string) => [...describeValues(open, codeOf(open, name)).arguments.values()].map((texts) => texts.join(", "));

test("the call that touches the pages of a large frame keeps the arguments, and other calls do not", () => {
  const large = flowOf("large"); // after the call: mov rbx, rcx; mov eax, [rbx + 8]
  expect([...large.steps.values()].find(({ instruction }) => instruction.operation.kind === "load")!.base).toBe(large.start[RCX]!);
  const again = flowOf("again");
  expect([...again.calls.values()].map(({ registers }) => registers[RCX] === again.start[RCX])).toEqual([true, false]);
});

test("a call gives its arguments by position, and a number with a fraction takes one", () => {
  // copyTo(this, result, to), mix(2.5f, shape, point), hidden(shape) and add(point, *point)
  expect(callsIn(shapes, "useAll")).toEqual(["&var_48, &var_38, arg1", "?, &var_48, arg1", "&var_48", "arg1, arg1"]);
});

test("a negative number has its sign when the name of the function says it, and an error code does not", () => {
  expect(callsIn(exports, "all")).toEqual(["arg1", "?, 1", "0x80070057, -5", "-2, 7"]);
});

test("the place for a large result is an argument of the calls to a function without a name, and not a part of a format", () => {
  const relay = codeOf(exports, "start").calls.map(({ to }) => (to.kind === "function" ? exports.names.ofFunction(to.address) : ""));
  expect(callsIn(exports, "start")).toEqual(["arg1, &var_30, 5", "arg1, &var_50, 6"]);
  expect(relay.map((name) => callsIn(exports, name))).toEqual([["arg1, arg3"], ['u64[arg1], "%d", u32(arg3)']]);
});

test("the size of a large frame in rax is not an argument, and the arguments are still there after the call that gets it", () => {
  expect(callsIn(library, "again")).toEqual(["", ""]);
  expect(new ParametersReader(library).of(codeOf(library, "large").address)).toEqual({ registers: [RCX], isVariadic: false });
});

test("a function with `...` keeps its registers next to the arguments on the stack, and its callers do not need all of them", () => {
  // int say(const char *format, ...) and word sum(word a, word b, word c, word d, word e, word f)
  const reader = new ParametersReader(emulate);
  expect(reader.of(codeOf(emulate, "say").address)!.isVariadic).toBe(true);
  expect(reader.of(codeOf(emulate, "sum").address)).toEqual({ registers: [RCX, 2, 8, 9], isVariadic: false });
});
