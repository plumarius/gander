import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { type DebugType, loadImage, readDebugInfo, type TypeId, type TypeTable, withSourceNames } from "../../loaders/index.ts";
import { analyzeImage, type OpenImage } from "../openImage.ts";
import { loadFile } from "../storage/loadFile.ts";
import { describeIncoming } from "./describeIncoming.ts";
import { spreadDeclarations } from "./spread.ts";

const decoder = await openDecoder();

async function read(fixture: string) {
  const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf", fixture)).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return { bytes, image: loaded.image, debug: await readDebugInfo(loaded.image, bytes) };
}

const methods = await read("methods.so"); // built from methods.cpp

/** What the functions get when somebody declares only some records, as C does it: with no namespace. `rename`: other names for symbols. `known`: how many members to declare. */
function incomingOf({ image, bytes, debug }: typeof methods, records: readonly string[], { rename = {}, known = Infinity, isWritten = true }: { rename?: Record<string, string>; known?: number; isWritten?: boolean } = {}) {
  const { types } = debug;
  const plain = (name: string | null) => name && name.replace(/^gfx::|<.*/g, "");
  const declared: TypeTable = {
    ids: [...types.ids].filter((id) => { const type = types.get(id); return type.kind === "struct" && type.name !== null && records.includes(plain(type.name)!); }),
    get: (id) => { const type = types.get(id); return type.kind === "struct" ? { ...type, name: plain(type.name), members: type.members.slice(0, known) } : type; },
  };
  const symbols = image.symbols.map((symbol) => ({ ...symbol, name: rename[symbol.name] ?? symbol.name }));
  const open = analyzeImage(decoder, { ...image, symbols, debugSections: [] }, { ...debug, functions: [], globals: [] }, bytes);
  open.declarations.replace("test", { functions: new Map(), headers: new Map(), types: declared, written: new Set(isWritten ? records : []) });
  for (const _ of spreadDeclarations(open));
  return (name: string) => describeIncoming(open, open.names.find(name)[0]!).map(({ place, text }) => `${place}: ${text}`);
}

test("the name of a method gives its object and its parameters the records that somebody declared", () => {
  const incoming = incomingOf(methods, ["Shape", "Text"]);
  expect(incoming("gfx::Shape::Shape")).toEqual(["rdi: Shape *, from its name"]);
  expect(incoming("gfx::Shape::area")).toEqual(["rdi: Shape *, from its name"]);
  expect(incoming("gfx::Shape::grow")).toEqual(["rdi: Shape *, from its name", "rdx: Shape *, from its name", "rcx: Text *, from its name"]);
  expect(incoming("measure")).toEqual(["rdi: Shape *, from its name"]); // the number is in xmm0
  expect(incoming("total")).toEqual(["rdi: Shape *, from gfx::Shape::area"]);
});

test("a hidden place for the result moves the others, and a method that could be static has no object", () => {
  const incoming = incomingOf(methods, ["Shape", "Text"]);
  expect(incoming("gfx::Shape::describe")).toEqual(["rsi: Shape *, from its name"]);
  expect(incoming("gfx::Shape::copy")).toEqual(["rsi: Shape *, from its name"]);
  expect(incoming("_ZNK3gfx5Shape5titleEv")).toEqual(["rsi: Shape *, from its name"]);
  expect(incoming("label")).toEqual(["rsi: Shape *, from its name"]);
  expect(incoming("jump")).toEqual(["rsi: Shape *, from label"]);
  for (const name of ["gfx::Shape::smallest", "gfx::Shape::title", "gfx::Shape::chain", "gfx::Shape::trace", "gfx::Shape::parse"]) expect(incoming(name)).toEqual([]);
});

test("a constructor with a table for its virtual bases does not take its parameters from the name", () => {
  const { image, debug, bytes } = methods;
  const at = (name: string) => image.symbols.find((symbol) => symbol.name === name)!.address;
  const symbols = image.symbols.map((symbol) => (symbol.address === at("_ZN3gfx5LayerC2EPNS_4TextEi") ? { ...symbol, sourceName: "for_a_base" } : symbol));
  const incoming = incomingOf({ image: { ...image, symbols }, debug, bytes }, ["Layer", "Text"]);
  expect(incoming("gfx::Layer::Layer")).toEqual(["rdi: Layer *, from its name", "rsi: Text *, from its name"]);
  expect(incoming("for_a_base")).toEqual(["rdi: Layer *, from its name", "rdx: Text *, from Page::Page"]); // what its caller gives says the rest
});

test("a record is not the one of a template, or of one of two classes with its name", () => {
  expect(incomingOf(methods, ["Box"])("Box<long>::get")).toEqual([]);
  const other = "_ZNK2ui5Shape4areaEv"; // ui::Shape::area
  const incoming = incomingOf(methods, ["Shape"], { rename: { _ZNK3gfx5Shape4areaEv: other } });
  expect([incoming("ui::Shape::area"), incoming("gfx::Shape::grow")]).toEqual([[], []]);
  // The other class can have only functions that the linker made local, and they get no types themselves.
  const symbols = methods.image.symbols.map((symbol) => (symbol.name === "_ZNK3gfx5Shape4areaEv" ? { ...symbol, binding: "local" as const, name: other } : symbol));
  expect(incomingOf({ ...methods, image: { ...methods.image, symbols } }, ["Shape"])("gfx::Shape::grow")).toEqual([]);
});

test("a record of a header is not a class of the program that only ends with its name", () => {
  expect(incomingOf(methods, ["Shape"], { isWritten: false })("gfx::Shape::area")).toEqual([]);
  expect(incomingOf(methods, ["Round"], { isWritten: false })("Round::turn")).toEqual(["rdi: Round *, from its name"]);
});

test("a class in a namespace without a name can be another one in each file", () => {
  const incoming = incomingOf(methods, ["Round"], { rename: { _ZNK5Round4turnEv: "_ZNK12_GLOBAL__N_15Round4turnEv" } });
  expect(incoming("(anonymous namespace)::Round::turn")).toEqual([]);
});

test("a function gets no record that its name does not have, but it can get the first part of one", () => {
  expect(incomingOf(methods, ["Shape", "Round"])("gfx::weigh")).toEqual([]);
  expect(incomingOf(methods, ["Shape", "Ring"])("Ring::open")).toEqual(["rdi: Shape *, from gfx::Shape::area", "result: Shape *, from gfx::Shape::area"]);
});

test("the parameters after one of two registers are not known", () => {
  const incoming = incomingOf(methods, ["Shape"]);
  expect([incoming("hold"), incoming("pick")]).toEqual([[], []]);
});

test("what one branch does with a parameter does not change what the name says", () => {
  const incoming = incomingOf(methods, ["Shape", "Round"]);
  expect([incoming("choose"), incoming("peek")]).toEqual([["rdi: Shape *, from its name"], ["rdi: Shape *, from choose"]]);
});

test("the address of a member that nobody declared is not one of the record", () => {
  const incoming = incomingOf(methods, ["Shape"], { known: 1 });
  expect([incoming("tall"), incoming("read_long")]).toEqual([["rdi: Shape *, from its name"], []]);
});

test("two names at one address must say the same", () => {
  for (const [own, other] of [["_ZNK3gfx5Shape4areaEv", "_ZNK3gfx6Circle4areaEv"], ["_Z5labelPN3gfx5ShapeE", "_Z5otherPN3gfx4TextE"], ["_ZNK3gfx5Shape4areaEv", "in_c"]] as const) {
    const symbol = methods.image.symbols.find(({ name }) => name === own)!;
    const image = { ...methods.image, symbols: [...methods.image.symbols, { ...symbol, name: other }] };
    expect(incomingOf({ ...methods, image }, ["Shape", "Text"])(own)).toEqual([]);
  }
});

test("the name of a function that only the compiler knows does not say what it takes, and the linker does not change the others", () => {
  const measure = (isHidden: boolean) => {
    const symbols = methods.image.symbols.map((symbol) => (symbol.sourceName === "measure" ? { ...symbol, binding: "local" as const, isHidden } : symbol));
    return incomingOf({ ...methods, image: { ...methods.image, symbols } }, ["Shape"])("measure");
  };
  expect([measure(false), measure(true)]).toEqual([[], ["rdi: Shape *, from its name"]]);
});

test("the type of a variable on the stack does not go to another call, because two variables can have one place", () => {
  const incoming = incomingOf(methods, ["Text"]);
  expect([incoming("write"), incoming("clear")]).toEqual([["rdi: Text *, from its name"], []]);
});

/** Declares records with these names, and the members of `gfx::Shape` in methods.cpp. */
function declareAsShape(open: OpenImage, names: readonly string[]): void {
  const { types } = methods.debug;
  const shape = [...types.ids].find((id) => { const type = types.get(id); return type.kind === "struct" && type.name === "gfx::Shape"; })!;
  const declared: TypeTable = { ids: names.map((_, id) => id as TypeId), get: (id) => names[id] === undefined ? types.get(id) : { ...types.get(shape), name: names[id] } as DebugType };
  open.declarations.replace("test", { functions: new Map(), headers: new Map(), types: declared, written: new Set(names) });
}

test("on Windows the names say all: which methods are static, and which get a place for the result after the object", async () => {
  const path = join(import.meta.dir, "../../../tests/fixtures/pe/shapes.dll"); // built from shapes.cpp
  const bytes = await Bun.file(path).bytes();
  const loaded = await loadFile(path, bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  // A file can have names as long as it wants.
  const symbols = [...loaded.image.symbols, { ...loaded.image.symbols[0]!, name: `?${"a".repeat(1_000_000)}` }];
  const open = analyzeImage(decoder, { ...loaded.image, symbols }, await readDebugInfo(loaded.image, bytes), bytes);
  declareAsShape(open, ["Shape", "Point"]);
  for (const _ of spreadDeclarations(open));
  const incoming = (name: string) => describeIncoming(open, open.names.find(name)[0]!).map(({ place, text }) => `${place}: ${text}`);
  expect(incoming("Shape::copyTo")).toEqual(["rcx: Shape *, from its name", "r8: Point *, from its name"]);
  expect(incoming("Shape::add")).toEqual(["rcx: Point *, from its name", "rdx: Point *, from its name"]);
  expect(incoming("Shape::mix")).toEqual(["rdx: Shape *, from its name", "r8: Point *, from its name"]); // the number is in xmm0
  expect(incoming("Shape::next")).toEqual(["rcx: Shape *, from its name"]);
});

/** What the functions of classes.dll get when somebody declares some records. `without`: the RTTI of these classes is damaged. `symbols`: only these are there, with these names. */
async function incomingInClasses(records: readonly string[], { without = [], symbols = {} }: { without?: readonly string[]; symbols?: Record<string, string> } = {}) {
  const path = join(import.meta.dir, "../../../tests/fixtures/pe/classes.dll"); // built from classes.cpp
  const bytes = await Bun.file(path).bytes();
  const loaded = await loadFile(path, bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  const rdata = loaded.image.sections.find(({ name }) => name === ".rdata")!;
  for (const { name, address } of loaded.image.symbols) {
    // How many bases the class has.
    if (without.some((each) => name === `??_R3${each}@@8`)) new DataView(bytes.buffer).setUint32(Number(address - rdata.address! + rdata.offset!) + 8, 0, true);
  }
  const image = { ...loaded.image, symbols: loaded.image.symbols.flatMap((symbol) => (symbol.name in symbols ? withSourceNames([{ ...symbol, name: symbols[symbol.name]! }]) : [])) };
  const open = analyzeImage(decoder, image, await readDebugInfo(image, bytes), bytes);
  declareAsShape(open, records);
  for (const _ of spreadDeclarations(open));
  return (name: string) => describeIncoming(open, open.names.find(name)[0]!).map(({ place, text }) => `${place}: ${text}`);
}

test("a virtual function of MSVC gets the class of its table, also when the class has many tables or no name for its namespace", async () => {
  const incoming = await incomingInClasses(["Named", "Hidden", "Square"]);
  expect(incoming("Named::virtual_1")).toEqual(["rcx: Named *, from its name"]);
  expect(incoming("gfx::Square::virtual_0")).toEqual(["rcx: Square *, from its name"]);
  expect(incoming("`anonymous namespace'::Hidden::virtual_0")).toEqual(["rcx: Hidden *, from its name"]);
});

test("when nothing says the bases of a class, its functions can be of a base", async () => {
  expect((await incomingInClasses(["Named"], { without: ["Named"] }))("Named::virtual_1")).toEqual([]);
});

test("a class can start with a record when its bases have it, or when nothing says them", async () => {
  const get = async (scope: string, without: readonly string[]) => {
    const half = `?half@${scope}@@QEAAHXZ`;
    const symbols = { "?measure@@YAHPEAVShape@@@Z": "?measure@@YAHPEAVShape@@@Z", "?half@Square@gfx@@QEAAHXZ": half };
    return (await incomingInClasses(["Shape"], { without, symbols }))(half);
  };
  expect(await get("Square@gfx", [])).toEqual(["rcx: Shape *, from measure"]);
  expect(await get("Named", [])).toEqual([]);
  expect(await get("Named", ["Named"])).toEqual(["rcx: Shape *, from measure"]);
});

test("a class of MSVC starts with its base that has virtual functions, in any order of the source", async () => {
  const get = async (scope: string, record: string, encoded: string) => {
    const half = `?half@${scope}@@QEAAHXZ`;
    const symbols = { "?measure@@YAHPEAVShape@@@Z": `?measure@@YAHPEA${encoded}@@@Z`, "?half@Square@gfx@@QEAAHXZ": half };
    return (await incomingInClasses([record], { symbols }))(half);
  };
  for (const scope of ["Road", "Path"]) { // `Road : Place, Shape` and `Path : Shape, Place`
    expect(await get(scope, "Shape", "VShape")).toEqual(["rcx: Shape *, from measure"]);
    expect(await get(scope, "Place", "UPlace")).toEqual([]);
  }
});

test("a class of GCC keeps its name, also with a space before `&` that MSVC would not have", () => {
  const { image, debug, bytes } = methods;
  const area = image.symbols.find(({ name }) => name === "_ZNK3gfx5Shape4areaEv")!;
  const symbols = [{ ...area, name: "_ZN3TwoILi1EXadL_Z11global_modeEEE5Shape4areaEv" }];
  const open = analyzeImage(decoder, { ...image, symbols, debugSections: [] }, { ...debug, functions: [], globals: [] }, bytes);
  Object.defineProperty(open.classes, "all", { value: [{ name: "Two<1, &global_mode>::Shape", abi: "itanium", typeInfo: area.address, table: null, part: null, offset: 0, virtual: [], imported: [], bases: [], base: null }] });
  declareAsShape(open, ["Shape"]);
  for (const _ of spreadDeclarations(open));
  expect(describeIncoming(open, area.address).map(({ place, text }) => `${place}: ${text}`)).toEqual(["rdi: Shape *, from its name"]);
});
