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
const stack = await open("stack.dll");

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

test("an argument on the stack can be a number, also when the code writes it with `and` or `or`", () => {
  expect(callsIn(stack, "numbers")).toEqual(['arg1, arg2, arg3, arg4, 0x3f, "text", 7', "ecx, edx, r8d, r9d, -1, 0, 0"]);
});

test("an argument on the stack can come from memory with a push", () => {
  expect(callsIn(stack, "pushed")).toEqual(["arg1, arg2, arg3, arg4, arg2, u64[arg1 + 8], u64[arg1 + 0x10]"]);
});

test("a number on the stack is an argument when all the paths write the same one", () => {
  expect(callsIn(stack, "paths")).toEqual(["arg1, arg2, arg3, arg4, ?, 0, 5"]);
});

test("a call only gets the bytes of a value on the stack that nothing wrote over", () => {
  expect(callsIn(stack, "changed")).toEqual(["arg1, arg2, arg3, arg4, ?, ?, ?"]);
  expect(callsIn(stack, "cleared")).toEqual(["ecx, arg2, arg3, arg4, ?, ?, ?"]);
  expect(callsIn(stack, "both")).toEqual(["arg1, arg2, arg3, arg4, ?, ?, ?"]);
  expect(callsIn(stack, "halves")).toEqual(["arg1, arg2, arg3, arg4, var_4, 0, arg2"]);
});

test("a push of a variable has its name, also when other code can have the address of the one next to it", () => {
  expect(callsIn(stack, "near")).toEqual(["&var_10, arg2, arg3, arg4, 0, 0, var_8"]);
});

test("a jump to another function has the return address below the arguments", () => {
  expect(callsIn(stack, "jumps")).toEqual(["arg1, arg2, arg3, arg4, 1, 0, 2"]);
});

test("the bits of a number with a fraction are not the number", () => {
  expect(callsIn(stack, "floats")).toEqual(["arg1, arg2, arg3, arg4, ?"]);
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
