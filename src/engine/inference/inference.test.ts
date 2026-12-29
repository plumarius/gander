import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { analyzeImage, type OpenImage } from "../openImage.ts";
import { readLibc } from "../signatures/libc.ts";
import { argumentsOf, C } from "./convention.ts";
import { describeValues } from "./describeValues.ts";

// Built from network.c.
const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf/network.so")).bytes();
const loaded = loadImage(bytes);
if (loaded.kind !== "loaded") throw new Error(loaded.reason);
const debug = await readDebugInfo(loaded.image, bytes);
const decoder = await openDecoder();
const libc = await readLibc();
const withDebug = analyzeImage(decoder, loaded.image, debug, bytes, { libraryTypes: libc });
/** The same program without debug information, so gander only knows what libc says. */
const stripped = analyzeImage(decoder, loaded.image, { ...debug, functions: [], globals: [] }, bytes, { libraryTypes: libc });

/** What the instructions of a function mean, in the order of the code: `parameter = operand`. */
function meaningsOf(open: OpenImage, name: string): string[] {
  const entry = open.functions.at(withDebug.names.find(name)[0]!)!;
  if (entry.kind !== "code") throw new Error(`${name} has no code`);
  return [...describeValues(open, entry).meanings].sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, { operand, argument }]) => (argument === null ? operand! : `${argument} = ${operand ?? "?"}`));
}

test("without debug information, the calls to libc say what the values are", () => {
  // Nothing says the name of a variable. `list` is a pointer that getaddrinfo writes, and the loop goes through `ai_next`.
  expect(meaningsOf(stripped, "dial")).toEqual([
    "var_20", "var_58", "var_48", "var_38", "addrinfo.ai_socktype", "req = &var_58", "pai = &var_20", "var_20", "addrinfo->ai_next",
    "domain = addrinfo->ai_family", "type = addrinfo->ai_socktype", "protocol = addrinfo->ai_protocol",
    "addr = addrinfo->ai_addr", "len = addrinfo->ai_addrlen", "fd = ?", "fd = ?", "var_20",
  ]);
});

test("the debug information gives the names of the variables", () => {
  expect(meaningsOf(withDebug, "add")).toEqual(["size = ?", "client->fd", "dest = &client->name", "n = ?", "src = ?", "clients", "client->next", "clients"]);
  expect(meaningsOf(withDebug, "main")).toEqual(["host = argv[1]", "port = argv[2]"]);
});

test("two variables of different blocks can be in the same place of the stack", () => {
  // `info` and `now` start at the same place, and the debug information says where each block is. The first timer is 0.
  expect(meaningsOf(withDebug, "age")).toEqual(["buf = &var_a0", "info.st_mtim.tv_sec", "timer = ?", "now", "timer = &now", "tm->tm_year"]);
  expect(meaningsOf(stripped, "age")[1]).toBe("stat.st_mtim.tv_sec");
});

test("the arguments are in the registers that the debug information says", () => {
  const registersOf = (name: string, origin: "debugInfo" | "user") =>
    argumentsOf(C, { ...withDebug.signatures.at(withDebug.names.find(name)[0]!)!, origin }).map(({ name, place }) => `${name} ${"register" in place ? place.register : `stack+${place.stack}`}`);
  // The first register is for the result, and the large struct is on the stack.
  expect(registersOf("in_order", "user")).toEqual(["a 6", "skipped stack+0", "pair 2", "last 8"]);
  expect(registersOf("in_order", "debugInfo")).toEqual(["a 6", "skipped stack+0", "last 8"]); // it does not describe a pair of registers
  // A struct with a float uses registers of both kinds, so what comes after it needs the debug information.
  expect(registersOf("not_known", "user")).toEqual(["a 7"]);
  expect(registersOf("not_known", "debugInfo")).toEqual(["a 7", "b 2"]);
});
