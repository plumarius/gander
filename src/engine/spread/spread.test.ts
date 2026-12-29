import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import { describeValues } from "../inference/describeValues.ts";
import { analyzeImage } from "../openImage.ts";
import { readLibc } from "../signatures/libc.ts";
import { describeIncoming } from "./describeIncoming.ts";
import { spreadDeclarations } from "./spread.ts";

// Built from declared.c.
const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf/declared.so")).bytes();
const loaded = loadImage(bytes);
if (loaded.kind !== "loaded") throw new Error(loaded.reason);
const debug = await readDebugInfo(loaded.image, bytes);
const decoder = await openDecoder();
const libc = await readLibc();
const startOf = (name: string): Address => debug.functions.find((entry) => entry.name === name)!.ranges[0]!.start;

/** The program without debug information, where the user declares some functions as they are in the source. */
function declare(...names: string[]) {
  return declareBy("user", names);
}

/** `symbols`: names for functions, which have none here. */
function declareBy(by: "user" | "agent", names: readonly string[], more: readonly string[] = [], symbols: Record<string, string> = {}) {
  const image = loaded.kind === "loaded" ? loaded.image : null!;
  const named = Object.entries(symbols).map(([name, symbol]) => ({ ...image.symbols.find(({ kind }) => kind === "function")!, address: startOf(name), name: symbol, sourceName: name }));
  const open = analyzeImage(decoder, { ...image, symbols: [...image.symbols.filter(({ address }) => !named.some((each) => each.address === address)), ...named] }, { ...debug, functions: [], globals: [] }, bytes, { libraryTypes: libc });
  const functions = [...names.map((name) => [name, by] as const), ...more.map((name) => [name, "user"] as const)]
    .map(([name, by]) => [startOf(name), { by, function: debug.functions.find((entry) => entry.name === name)! }] as const);
  open.declarations.replace(names.join(), { functions: new Map(functions), headers: new Map(), types: debug.types, written: new Set() });
  for (const _ of spreadDeclarations(open));
  return {
    /** The members that the code of a function uses, and the function that says so. */
    members(name: string) {
      const entry = open.functions.at(startOf(name))!;
      if (entry.kind !== "code") throw new Error(`${name} has no code`);
      const nameOf = (at: Address) => debug.functions.find(({ ranges }) => ranges[0]!.start === at)!.name;
      return [...describeValues(open, entry).meanings].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([, { operand, from }]) => (operand === null ? [] : [from === null ? operand : `${operand} from ${nameOf(from)}`]));
    },
    incoming: (name: string) => describeIncoming(open, startOf(name)).map(({ place, text, isDisagreement }) => `${place}: ${text.replaceAll(/sub_([0-9a-f]+)/g, (_, at) => debug.functions.find(({ ranges }) => ranges[0]!.start === BigInt(`0x${at}`))!.name!)}${isDisagreement ? " !" : ""}`),
  };
}

test("one declaration goes to the callers, and from them to the other functions that they call", () => {
  const { members, incoming } = declare("parse");
  expect(members("parse")).toEqual(["conn->owner", "server->count", "conn->buf", "conn->used"]);
  // `parse_twice` only gives its parameter to `parse`, and `run` learns from that.
  expect(incoming("parse_twice")).toEqual(["rdi: conn *, from parse"]);
  expect(incoming("open_conn")).toEqual(["result: conn *, from parse"]);
  expect(members("run")).toEqual(["conn->owner from parse"]);
  expect(incoming("walk")).toEqual(["rdi: conn *, from parse through run"]);
  expect(members("fill")).toEqual(["conn->fd", "conn->buf", "conn->used", "conn->used", "conn->used"].map((member) => `${member} from parse`));
});

test("a name of Microsoft with a pointer to anything takes no record away", () => {
  const { members } = declareBy("user", ["parse"], [], { fill: "?fill@@YAXPEBE@Z", walk: "?walk@@YAXPEAX@Z" });
  const without = declare("parse");
  for (const name of ["fill", "run", "walk"]) expect(members(name)).toEqual(without.members(name));
  expect(members("fill")).toContain("conn->fd from parse");
});

test("a function that gets different records has none of them, and gives none", () => {
  expect(declare("parse").incoming("first")).toEqual(["rdi: conn *, from parse through run"]);
  const { members, incoming } = declare("parse", "count");
  expect(incoming("first")).toEqual(["rdi: conn *, from parse through run or server *, from count through run !"]);
  expect(members("first")).toEqual([]);
  expect(members("fill")).toContain("conn->fd from parse"); // the others keep theirs
});

test("a function that nothing declares, and that gets no type, stays as it was", () => {
  const { members, incoming } = declare("count");
  expect([members("other"), incoming("other"), members("fill"), incoming("walk")]).toEqual([[], [], [], []]);
  expect(incoming("open_conn")).toEqual([]); // `run` still has the server in rsi when it calls it, and that is no argument
});

test("a function that gives back its parameter does not take the type of one caller to the others", () => {
  const { members, incoming } = declare("copy_client");
  expect(members("copy_client")).toEqual(["client->port"]); // through the result of `copy`
  expect(incoming("copy")).toEqual(["rdi: client *, from copy_client", "rsi: client *, from copy_client through copy_numbers"]);
  expect(members("copy_numbers")).toEqual([]);
});

test("a record is also the one that it starts with", () => {
  const { members, incoming } = declare("release", "use_client", "close_client");
  expect(incoming("finish")).toEqual(["rdi: client *, from use_client"]);
  expect(members("finish")).toEqual(["client->port from use_client"]);
  expect(incoming("put")).toEqual(["rdi: object *, from release"]);
  expect(members("put")).toEqual(["object->kind from release"]);
});

test("in C, the type of a record on the stack goes to the other functions that get its address", () => {
  const { incoming, members } = declare("number_of");
  expect(incoming("second")).toEqual(["rdi: request *, from number_of through run_request"]);
  expect(members("second")).toEqual(["request->number from number_of"]);
});

test("a record that is a part of another one on the stack does not take its place", () => {
  const membersFrom = (...names: string[]) => declare(...names).members("run_machine").filter((member) => !member.startsWith("&"));
  const ofMachine = ["machine.lanes[1].length from start", "machine.lanes[0].length from start", "machine.steps from start"];
  expect(membersFrom("start")).toEqual(ofMachine);
  expect(membersFrom("start", "push")).toEqual(ofMachine);
  expect(membersFrom("push")).toEqual(["lane.length from push", "lane.length from push", "var_18"]);
});

test("a parameter that a function only puts in a record on the stack is still one", () => {
  expect(declare("parse").incoming("queue")).toEqual(["rdi: conn *, from parse through parse_later"]);
});

test("one member of a union does not go on, because the record can have another one there", () => {
  const { members, incoming } = declare("deliver");
  expect(members("deliver")).toContain("message->about.conn"); // it is still the name of the place
  expect(incoming("about")).toEqual([]);
  expect(incoming("from")).toEqual(["rdi: server *, from deliver"]);
});

test("what an agent says never takes away what the user said", () => {
  expect(declareBy("agent", ["count"], ["parse"]).incoming("first")).toEqual(["rdi: conn *, from parse through run"]);
});
