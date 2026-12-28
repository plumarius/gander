import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { type CallingConvention, loadImage, type Member, readDebugInfo, type TypeId, type TypeTable } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import { analyzeImage } from "../openImage.ts";
import { describeIncoming } from "../spread/describeIncoming.ts";
import { spreadDeclarations } from "../spread/spread.ts";
import { argumentsOf, conventionAt } from "./convention.ts";
import { describeValues } from "./describeValues.ts";
import { GO_REGISTERS } from "./goConvention.ts";
import { nameOfRegister } from "./variables.ts";

// Built from go.c. Its code takes the arguments where Go does.
const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf/go.so")).bytes();
const loaded = loadImage(bytes);
if (loaded.kind !== "loaded") throw new Error(loaded.reason);
const { image } = loaded;
const debug = await readDebugInfo(image, bytes);
const decoder = await openDecoder();
const known = (name: string) => debug.functions.find((entry) => entry.name === name)!;
const startOf = (name: string): Address => known(name).ranges[0]!.start;

/** The program without debug information, where the user declares some functions. */
function declare(names: readonly string[], convention: CallingConvention) {
  const conventions = new Map(debug.functions.map(({ ranges }) => [ranges[0]!.start, convention]));
  const open = analyzeImage(decoder, { ...image, conventions }, { ...debug, functions: [], globals: [] }, bytes);
  open.declarations.replace("test", { functions: new Map(names.map((name) => [startOf(name), { by: "user", function: known(`${name}_as_c`) }])), headers: new Map(), types: debug.types, written: new Set() });
  for (const _ of spreadDeclarations(open));
  return open;
}

test("each part of an argument has a register, and an argument that does not fit is on the stack", () => {
  const placesOf = (convention: CallingConvention, name = "in_order") => {
    const open = declare([], convention);
    return argumentsOf(conventionAt(open, startOf(name)), { origin: "user", function: known(name), types: debug.types }).map(({ name, place }) => `${name} ${"register" in place ? nameOfRegister(place.register) : place.stack}`);
  };
  expect(placesOf("goRegisters")).toEqual([
    "a.data rax", "a.size rbx", "b.text.data rcx", "b.text.size rdi", "c 0", "e.only[0] rsi", "f r8", "g.data r9", "g.size r10",
    "h 16", "i r11", "j 32", "k 40", // `i` still takes the last register
  ]);
  expect(placesOf("goStack")).toEqual(["a 0", "b 16", "c 48", "e 64", "f 72", "g 80", "h 96", "i 112", "j 113", "k 120"]);
  const unnamed = { ...known("in_order"), parameters: known("in_order").parameters.slice(0, 1).map((each) => ({ ...each, name: null })) };
  expect(argumentsOf(GO_REGISTERS, { origin: "user", function: unnamed, types: debug.types }).map(({ name }) => name)).toEqual([null, null]);
  // `b` has no bytes and aligns the next one. `d` is a complex number: two floats, also when both fit in 8 bytes.
  expect(placesOf("goRegisters", "with_gaps")).toEqual(["a rax", "c rbx", "e rcx"]);
  expect(placesOf("goStack", "with_gaps")).toEqual(["a 0", "c 8", "d 12", "e 24"]);
});

test("a damaged record that has itself inside gives a place, and soon", () => {
  const inside = Array.from({ length: 8 }, (_, i): Member => ({ kind: "member", name: `m${i}`, type: 0 as TypeId, offset: 0n, bits: null }));
  const types: TypeTable = { ids: [], get: () => ({ kind: "struct", name: "damaged", size: 8n, members: inside, declared: null }) };
  const damaged = { ...known("find_as_c"), parameters: [{ ...known("find_as_c").parameters[0]!, type: 0 as TypeId }] };
  expect(argumentsOf(GO_REGISTERS, { origin: "debugInfo", function: damaged, types }).map(({ place }) => place)).toEqual([{ stack: 0 }]);
});

test("a declared type goes through the registers of Go", () => {
  const open = declare(["parse", "find"], "goRegisters");
  const incoming = (name: string) => describeIncoming(open, startOf(name)).map(({ place, text }) => `${place}: ${text.split(",")[0]}`);
  expect(incoming("run")).toEqual(["rax: conn *"]);
  expect(incoming("use")).toEqual(["rbx: conn *"]);
  const run = open.functions.at(startOf("run"))!;
  if (run.kind !== "code") throw new Error("run has no code");
  expect([...describeValues(open, run).meanings.values()].flatMap(({ operand, argument }) => argument ?? operand ?? [])).toEqual(["var_10", "var_10", "conn->buf", "number"]);
});

test("nothing goes through registers to a function that has its arguments on the stack", () => {
  const open = declare(["parse", "find"], "goStack");
  expect(["run", "use"].flatMap((name) => describeIncoming(open, startOf(name)))).toEqual([]);
});
