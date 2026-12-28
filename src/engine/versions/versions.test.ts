import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { type Address, address, hex } from "../../shared/index.ts";
import { analyzeImage } from "../openImage.ts";
import { compareVersions } from "./compareVersions.ts";
import { diffFunction } from "./diffFunction.ts";
import { matchVersions } from "./matchVersions.ts";
import { pairAlike } from "./pairAlike.ts";
import { pairVersions } from "./pairVersions.ts";

const fixture = async (name: string) => Buffer.from(await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf", name)).bytes());

/** `changes`: bytes to write at some offsets. `names`: more symbols. */
async function open(name: string, changes: Record<number, readonly number[]> = {}, names: Record<string, string> = {}) {
  const bytes = await fixture(name);
  for (const [at, values] of Object.entries(changes)) bytes.set(values, Number(at));
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  const more = Object.entries(names).map(([name, at]) => ({ ...loaded.image.symbols[0]!, name, sourceName: name, address: address(BigInt(at)), table: "static" as const }));
  const image = { ...loaded.image, symbols: [...loaded.image.symbols, ...more] };
  const opened = analyzeImage(await openDecoder(), image, await readDebugInfo(loaded.image, bytes), bytes);
  for (const _ of opened.functions.discover());
  return opened;
}

const text = (at: Address | null) => (at === null ? null : hex(at));

test("the changes are the functions with other code, those of one version only, and the strings", async () => {
  const [old, next] = [await open("rebuilt-old.so"), await open("rebuilt-new.so")];
  const changes = compareVersions(old, next, pairAlike(matchVersions(old, next)));
  expect(changes.map((change) => [change.kind, text(change.from), text(change.to), "text" in change ? change.text : null])).toEqual([
    ["function", "0x1190", "0x11e0", null], ["function", "0x12f0", "0x1350", null],
    ["function", "0x1290", null, null], ["function", "0x12c0", null, null],
    ["function", null, "0x1110", null], ["function", null, "0x1310", null],
    ["string", "0x200f", null, "closed the old one %d\n"], ["string", null, "0x2000", "too long: %d\n"],
  ]);
  expect(compareVersions(old, old, matchVersions(old, old))).toEqual([]);
});

test("a number of the data and the function of a call are changes too", async () => {
  const old = await open("rebuilt-old.so");
  const limits = [...matchVersions(old, old).data.keys()].find((at) => old.memory.readInt32(at) === 3 && old.memory.readInt32(address(at + 4n)) === 5)!;
  const offset = (await fixture("rebuilt-old.so")).indexOf(old.memory.read(limits, 16));
  const data = await open("rebuilt-old.so", { [offset + 8]: [8] });
  expect(compareVersions(old, data, matchVersions(old, data))).toEqual([{ kind: "data", from: limits, to: limits, offset: 8, before: new Uint8Array([7, 0, 0, 0]), after: new Uint8Array([8, 0, 0, 0]) }]);
  // `start` calls 0x12c0 at 0x136a, and now it calls 0x1290 there.
  const call = await open("rebuilt-old.so", { 0x136b: [0x21, 0xff, 0xff, 0xff] });
  const matches = matchVersions(old, call);
  expect(compareVersions(old, call, matches)).toContainEqual({ kind: "function", from: address(0x12f0n), to: address(0x12f0n), same: 45, count: 46, added: 1, isSure: true, flags: [], what: { checks: [], limits: [], uses: [], offsets: null, text: null } });
  expect(diffFunction(old, call, matches, address(0x12f0n), address(0x12f0n)).lines.filter((line) => line.in !== "both").map((line) => [line.in, line.row.text.operands])).toEqual([["old", "0x12c0"], ["new", "0x1290"]]);
});

test("a function without calls to it is paired by its code, and its diff leaves out the places of the stack that moved", async () => {
  const [old, next] = [await open("slots-old.so"), await open("slots-new.so")];
  const sure = matchVersions(old, next);
  const matches = pairAlike(sure);
  const [[from, { to, why }]] = [...matches.functions].filter(([at]) => !sure.functions.has(at)) as [[Address, { to: Address; why: string }]];
  expect(why).toBe("alike");
  const { lines, slots } = diffFunction(old, next, matches, from, to);
  const textOf = (wanted: string) => lines.flatMap(({ in: where, row }) => (where === wanted ? [`${row.text.mnemonic} ${row.text.operands}`] : []));
  expect(slots).toContainEqual({ from: -0x68, to: -0x78 });
  expect(textOf("new")).toContain("mov esi, 0x30");
  expect(textOf("old").filter((line) => line.includes("[rsp"))).toEqual([]);
  expect(textOf("both").length + textOf("old").length).toBe(sure.old.get(from)!.positions.length);
  expect(textOf("both").length + textOf("new").length).toBe(sure.next.get(to)!.positions.length);
});

test("small changes: another function in a call or in a table of pointers, another short text, another case, another element", async () => {
  const [old, next] = [await open("edited-old.so"), await open("edited-new.so")];
  const matches = matchVersions(old, next);
  const changes = compareVersions(old, next, matches);
  const nameOf = (at: Address | null) => (at === null ? null : old.names.ofFunction(at));
  expect(changes.map((change) => (change.kind === "function" ? nameOf(change.from) : change.kind === "data" ? [change.before, change.after].map((value) => (typeof value === "bigint" ? "pointer" : Buffer.from(value).toString())) : null))).toEqual(["moves", "calls", ["rb\0", "wb\0"], ["pointer", "pointer"]]);

  const cases = [...old.functions].find((entry) => entry.kind === "code" && entry.switches.length > 0)!;
  const table = Number(cases.kind === "code" && cases.switches[0]!.table);
  const bytes = await fixture("edited-old.so");
  const [first, second] = [bytes.subarray(table + 4, table + 8), bytes.subarray(table + 8, table + 12)];
  const swapped = await open("edited-old.so", { [table + 4]: [...second, ...first] });
  expect(compareVersions(old, swapped, matchVersions(old, swapped))).toMatchObject([{ kind: "function", from: cases.address, added: 1 }]);

  const read = bytes.indexOf(new Uint8Array([0x8b, 0x7c, 0x24, 0x10])); // mov edi, [rsp + 0x10]
  const element = await open("edited-old.so", { [read + 3]: [0x14] });
  const found = matchVersions(old, element);
  const [change] = compareVersions(old, element, found);
  expect(change).toMatchObject({ kind: "function", added: 1 });
  expect(diffFunction(old, element, found, change!.from!, change!.to!).lines.filter((line) => line.in !== "both").map((line) => line.row.text.operands)).toEqual(["edi, dword ptr [rsp + 0x10]", "edi, dword ptr [rsp + 0x14]"]);
});

test("a block in another place is not old and new code", async () => {
  const [old, next] = [await open("edited-old.so"), await open("edited-new.so")];
  const matches = matchVersions(old, next);
  const [from, { to }] = [...matches.functions].find(([at]) => old.names.ofFunction(at) === "moves")!;
  const { lines } = diffFunction(old, next, matches, from, to);
  const textsOf = (wanted: string) => lines.filter((line) => line.in === wanted).map(({ row }) => row.text.mnemonic);
  expect(textsOf("comes").length).toBe(7);
  expect(textsOf("comes")).toEqual(textsOf("leaves"));
  expect([textsOf("old"), textsOf("new")]).toEqual([["jl"], ["jge", "jmp"]]);
});

test("each changed function says what is new in it, and those with a new comparison are first", async () => {
  const [old, next] = [await open("fixed-old.so"), await open("fixed-new.so")];
  const changes = compareVersions(old, next, matchVersions(old, next));
  const found = changes.flatMap((change) => (change.kind === "function" && "what" in change ? [[old.names.ofFunction(change.from), change.what]] : []));
  const offsets = [{ from: 8, to: 16 }];
  expect(found).toEqual([
    ["copies", { checks: ["cmp edx, 0x1000 (jbe)"], limits: [], uses: [{ kind: "text", text: "chunk of %d bytes is too long" }, { kind: "import", text: "say" }], offsets: null, text: null }],
    ["limits", { checks: ["cmp edi, 0x201 (jb)"], limits: [], uses: [], offsets: null, text: null }],
    ["edge", { checks: ["cmp edi, esi (jl)"], limits: [], uses: [], offsets: null, text: null }],
    ["number", { checks: [], limits: [], uses: [], offsets: null, text: null }],
    ["grows", { checks: [], limits: ["cmp edi, 0x20 -> 0x30"], uses: [], offsets: null, text: null }],
    ["element", { checks: [], limits: [], uses: [], offsets: [{ from: 0x50, to: 0x4c }], text: null }],
    ["field_a", { checks: [], limits: [], uses: [], offsets, text: null }], ["field_b", { checks: [], limits: [], uses: [], offsets, text: null }], ["field_c", { checks: [], limits: [], uses: [], offsets, text: null }],
  ]);
  expect(changes.flatMap((change) => (change.kind === "string" ? [change.text] : []))).toEqual(["chunk of %d bytes is too long"]);
});

test("a function with a new feature flag is first, and the functions that read the flag do not count", async () => {
  const old = await open("rebuilt-old.so", {}, { Feature_1__private_IsEnabledDeviceUsage: "0x12c0" });
  const flagsOf = async (names: Record<string, string>, file = "rebuilt-new.so", before = old) => {
    const next = await open(file, {}, names);
    return compareVersions(before, next, pairVersions(before, next)).flatMap((change) => (change.kind === "function" && change.to !== null ? [[text(change.to), ...change.flags]] : []));
  };
  expect(await flagsOf({ "?__private_IsEnabled@?$FeatureImpl@U__WilFeatureTraits_Feature_2@@@details@wil@@QEAA_NXZ": "0x1310" })).toEqual([["0x1350", "Feature_2"], ["0x11e0"], ["0x1310"], ["0x1110"]]);
  expect(await flagsOf({ Feature_1__private_IsEnabledDeviceUsage: "0x1310" })).toEqual([["0x11e0"], ["0x1350"], ["0x1310"], ["0x1110"]]);
  // The code of the caller is equal, and it reads another flag.
  expect(await flagsOf({ Feature_2__private_IsEnabledDeviceUsage: "0x12c0" }, "rebuilt-old.so")).toEqual([["0x12f0", "Feature_2"]]);
  // Without names in the old file, nothing says that the flag is new.
  expect(await flagsOf({ Feature_2__private_IsEnabledDeviceUsage: "0x1310" }, "rebuilt-new.so", await open("rebuilt-old.so"))).toEqual([["0x11e0"], ["0x1350"], ["0x1310"], ["0x1110"]]);
});

test("a function without any instruction can be compared", async () => {
  const [old, next] = [await open("rebuilt-old.so", { 0x12f0: [0x06] }), await open("rebuilt-old.so")]; // no instruction starts with 06
  expect(compareVersions(old, next, matchVersions(old, next))).toContainEqual(expect.objectContaining({ from: address(0x12f0n), to: address(0x12f0n), same: 0, count: 0, added: 46 }));
});

test("the flags that few functions have are first", async () => {
  const old = await open("fixed-old.so", {}, { thing: "0x5000" });
  // `element` calls `trace` and not `ext`, which all the others call.
  const next = await open("fixed-new.so", { 0x7ca: [0x42] }, { Feature_1__private_IsEnabled: "0x1830", Feature_2__private_IsEnabled: "0x1810" });
  const changes = compareVersions(old, next, matchVersions(old, next));
  expect(changes.flatMap((change) => (change.kind === "function" && "what" in change ? [[old.names.ofFunction(change.from), ...change.flags]] : []))).toEqual([
    ["element", "Feature_2"],
    ...["number", "copies", "limits", "edge", "grows", "field_a", "field_b", "field_c"].map((name) => [name, "Feature_1"]),
  ]);
});

test("an address that moved is not a new comparison, and one with both opposite jumps is there once", async () => {
  const [old, next] = [await open("fixed-place-old"), await open("fixed-place-new")];
  const changes = compareVersions(old, next, pairAlike(matchVersions(old, next)));
  expect(changes.flatMap((change) => (change.kind === "function" && "what" in change ? [change.what.checks] : []))).toEqual([["cmp ebx, 0x30 (jg)"]]);
});

test("a line with another register is the same only when the register has the same value", async () => {
  const [old, next] = [await open("registers-old.so"), await open("registers-new.so")];
  const matches = matchVersions(old, next);
  const changes = compareVersions(old, next, matches);
  const linesOf = (from: Address) => diffFunction(old, next, matches, from, matches.functions.get(from)!.to).lines.flatMap(({ in: where, row }) => (where === "new" ? [`${row.text.mnemonic} ${row.text.operands}`] : []));
  expect(changes.map(({ from }) => [old.names.ofFunction(from!), linesOf(from!)])).toEqual([
    ["other_variable", ["cmp ebx, r13d"]], ["one_path", ["lea r13d, [rsi + 0x21]"]], ["parameter", ["mov esi, ebx"]], ["result", ["lea ecx, [rdx + 0x36]"]],
    ["other_number", ["mov r13d, edi", "mov r13d, 5", "cmp ebx, r13d"]], ["division", ["mov ecx, esi"]], ["part", ["mov r12b, 1", "cmp edx, r12d"]],
  ]);
});

test("two functions with the same code are the same when they use the same data", async () => {
  // The second one of each file uses `counters` in place of `limits`.
  const [old, next] = [await open("rebuilt-old.so", { 0x1173: [0x09, 0x2f, 0, 0] }), await open("rebuilt-new.so", { 0x11c3: [0xb9, 0x2e, 0, 0] })];
  expect(matchVersions(old, next).functions.get(address(0x1170n))).toEqual({ to: address(0x11c0n), why: "code" });
  const [same, sameNext] = [await open("rebuilt-old.so"), await open("rebuilt-new.so")];
  expect(matchVersions(same, sameNext).functions.has(address(0x1170n))).toBe(false); // both use `limits`, and nothing says which one is which
});

test("with other compiler options, what a function uses says which one it is", async () => {
  const [old, next] = [await open("options-old"), await open("options-new")];
  const matches = pairVersions(old, next);
  const changes = compareVersions(old, next, matches).filter(({ kind }) => kind === "function");
  const [run, start, say, header] = [["0x4010c9", "0x4013f0"], ["0x401121", "0x401450"], ["0x401027", "0x401040"], ["0x401054", "0x4010d0"]];
  expect(changes.flatMap(({ from, to }) => (from !== null && to !== null ? [[text(from), text(to)]] : [])).toSorted()).toEqual([say, header, run, start].toSorted());
  // `low` and `high` have the same facts, so they have no pair.
  expect(changes.filter(({ to }) => to === null).map(({ from }) => text(from))).toEqual(["0x40103a", "0x401097", "0x4010b0"]);
  // The probable ones go after the others.
  const isByFacts = changes.flatMap(({ from, to }) => (from !== null && to !== null ? [matches.functions.get(from)!.why === "facts"] : []));
  expect(isByFacts).toContain(true);
  expect(isByFacts).toEqual(isByFacts.toSorted());
});

test("a variable of the thread that moved is not a change", async () => {
  const [old, next] = [await open("options-old"), await open("options-new")];
  const matches = pairVersions(old, next);
  const { functions } = matches;
  expect(["0x401000", "0x401013"].map((at) => text(functions.get(address(BigInt(at)))?.to ?? null))).toEqual(["0x401000", "0x401020"]);
  const listed = compareVersions(old, next, matches).map(({ from }) => text(from));
  expect(listed).not.toContain("0x401000");
  expect(listed).not.toContain("0x401013");
});

test("the functions where only the same text is another one are one change", async () => {
  const [old, next] = [await open("version-text-old.so"), await open("version-text-new.so")];
  const changes = compareVersions(old, next, matchVersions(old, next));
  expect(changes.flatMap((change) => (change.kind === "function" ? [old.names.ofFunction(change.from!)] : []))).toEqual(["other_call", "compares", "hello", "hello_twice", "moves_variable"]);
  expect(changes.flatMap((change) => (change.kind === "functions" ? [{ text: change.text, names: change.pairs.map(({ from }) => old.names.ofFunction(from)) }] : []))).toEqual([
    { text: { from: "version 3.46.0", to: "version 3.46.1" }, names: ["version_only", "with_line", "two_lines"] },
  ]);
});
