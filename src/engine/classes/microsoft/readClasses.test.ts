import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../../decoder/index.ts";
import { type Image, loadImage, readDebugInfo } from "../../../loaders/index.ts";
import { type Address, address } from "../../../shared/index.ts";
import { describeAddress, referenceText } from "../../listing/reference.ts";
import { analyzeImage, type OpenImage } from "../../openImage.ts";
import { loadFile } from "../../storage/loadFile.ts";

const decoder = await openDecoder();
const FIXTURES = join(import.meta.dir, "../../../../tests/fixtures/pe");
const bytesOf = (file: string) => Bun.file(join(FIXTURES, file)).bytes(); // built from classes.cpp and shapes.cpp

function imageOf(bytes: Uint8Array): Image {
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return loaded.image;
}

async function withPdb(file: string): Promise<Image> {
  const loaded = await loadFile(join(FIXTURES, file), await bytesOf(file));
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return loaded.image;
}

const open = async (image: Image, bytes: Uint8Array) => analyzeImage(decoder, image, await readDebugInfo(image, bytes), bytes);

/** The file with another number of 32 bits at an address. */
function changed(bytes: Uint8Array, at: Address, value: number): Uint8Array {
  const copy = bytes.slice();
  const { address: start, offset } = imageOf(bytes).sections.findLast((section) => section.address! <= at)!;
  new DataView(copy.buffer).setUint32(Number(at - start! + offset!), value, true);
  return copy;
}

type Shown = [name: string, bases: readonly string[] | null, functions: readonly (string | null)[]];
const show = ({ classes, names }: OpenImage) => classes.all.map(({ name, part, bases, virtual }): Shown => [part === null ? name : `${name} for ${part}`, bases, virtual.map((at) => at && names.ofFunction(at).replace(/^sub_.*/, "?"))]);

/** The names and the bases come from the RTTI, and `functions` are those of the tables, in order. */
const tablesWith = (functions: Record<string, readonly string[]>) => {
  const hidden = "`anonymous namespace'::Hidden";
  const table = (name: string, bases: readonly string[]): Shown => [name, bases, functions[name] ?? []];
  return [
    table(`${hidden} for Named`, ["Named", "Plain"]), table(`${hidden} for Plain`, ["Named", "Plain"]), table("Named", []),
    table("gfx::Square for Shape", ["Shape", "Named"]), table("gfx::Square for Named", ["Shape", "Named"]), table("Shape", []),
    table("gfx::Button for Shape", ["gfx::Square"]), table("gfx::Button for Named", ["gfx::Square"]),
    // The names of its other tables say which one they are, so this one has no base.
    table("Icon", ["Plain", "gfx::Square"]), table("Icon for Shape", ["Plain", "gfx::Square"]), table("Icon for Named", ["Plain", "gfx::Square"]),
    table("Plain", []), table("Window for Window", ["Named"]), table("Window for Named", ["Named"]),
    table("Gate for Window", ["Window", "Fence"]), table("Gate for Named", ["Window", "Fence"]), table("Gate for Fence", ["Window", "Fence"]),
    table("Fence for Fence", ["Named"]), table("Fence for Named", ["Named"]),
    table("Door for Shape", ["Shape", "Named", "Place"]), table("Door for Named", ["Shape", "Named", "Place"]),
    table("Road", ["Place", "Shape"]), table("Path", ["Shape", "Place"]), table("Place", []), // `Place` has no functions
  ];
};

test("the classes of MSVC have the names of the PDB, and what the RTTI says of their bases", async () => {
  const image = await withPdb("classes.dll");
  const opened = await open(image, await bytesOf("classes.dll"));
  const named = ["Named::name", "Named::letters"];
  expect(show(opened)).toEqual([...tablesWith({
    "`anonymous namespace'::Hidden for Named": ["`anonymous namespace'::Hidden::virtual_0", "Named::letters"], "`anonymous namespace'::Hidden for Plain": ["Plain::plain"], Named: named,
    "gfx::Square for Shape": ["gfx::Square::area", "Shape::sides"], "gfx::Square for Named": ["gfx::Square::name", "Named::letters"], Shape: ["_purecall", "Shape::sides"],
    "gfx::Button for Shape": ["gfx::Square::area", "gfx::Button::sides", "gfx::Button::press"], "gfx::Button for Named": ["gfx::Square::name", "Named::letters"],
    Icon: ["Plain::plain"], "Icon for Shape": ["gfx::Square::area", "Shape::sides"], "Icon for Named": ["gfx::Square::name", "Icon::letters"],
    Plain: ["Plain::plain"], "Window for Window": ["Window::open"], "Window for Named": named,
    "Gate for Window": ["Window::open"], "Gate for Named": ["Gate::name`adjustor{0}'", "Named::letters"], "Gate for Fence": ["Fence::climb"], "Fence for Fence": ["Fence::climb"], "Fence for Named": named,
    "Door for Shape": ["Door::area", "Shape::sides"], "Door for Named": named, Road: ["Road::area", "Shape::sides"], Path: ["Path::area", "Shape::sides"],
  }), ["type_info", null, ["_purecall"]]]); // only a symbol says that it is there
  const inPdb = image.symbols.filter(({ name }) => name.startsWith("??_7")).map(({ address }) => address);
  expect(new Set(inPdb).difference(new Set(opened.classes.all.map(({ table }) => table)))).toEqual(new Set());
});

test("without the PDB, the RTTI has the same tables, and the names that the PDB would have", async () => {
  const bytes = await bytesOf("classes.dll");
  const opened = await open(imageOf(bytes), bytes);
  const { classes, names } = opened;
  const named = ["Named::virtual_0", "Named::virtual_1"];
  // A function that is only in the table for another part of the object gets another `this`, so it has no name.
  expect(show(opened)).toEqual(tablesWith({
    "`anonymous namespace'::Hidden for Named": ["`anonymous namespace'::Hidden::virtual_0", "Named::virtual_1"], "`anonymous namespace'::Hidden for Plain": ["Plain::virtual_0"], Named: named,
    "gfx::Square for Shape": ["gfx::Square::virtual_0", "Shape::virtual_1"], "gfx::Square for Named": ["?", "Named::virtual_1"], Shape: ["Shape::virtual_0", "Shape::virtual_1"],
    "gfx::Button for Shape": ["gfx::Square::virtual_0", "gfx::Button::virtual_1", "gfx::Button::virtual_2"], "gfx::Button for Named": ["?", "Named::virtual_1"],
    Icon: ["Plain::virtual_0"], "Icon for Shape": ["gfx::Square::virtual_0", "Shape::virtual_1"], "Icon for Named": ["?", "?"],
    Plain: ["Plain::virtual_0"], "Window for Window": ["Window::virtual_0"], "Window for Named": named,
    "Gate for Window": ["Window::virtual_0"], "Gate for Named": ["?", "Named::virtual_1"], "Gate for Fence": ["Fence::virtual_0"], "Fence for Fence": ["Fence::virtual_0"], "Fence for Named": named,
    "Door for Shape": ["Door::virtual_0", "Shape::virtual_1"], "Door for Named": named, Road: ["Road::virtual_0", "Shape::virtual_1"], Path: ["Path::virtual_0", "Shape::virtual_1"],
  }));
  expect(classes.all.find(({ name }) => name === "Window")!.base).toBeNull(); // a virtual base is somewhere else in the object
  const nameAt = (at: Address) => referenceText(describeAddress(opened, at));
  const inPdb = (await withPdb("classes.dll")).symbols.filter(({ name }) => /^\?\?_(7|R0)/.test(name) && !/type_info|Thrown/.test(name)); // nothing has the type of `Thrown` as a base
  expect(inPdb.map(({ address }) => nameAt(address))).toEqual(inPdb.map(({ sourceName }) => sourceName));
  expect(names.find("gfx::Square::`vftable'{for `Named'}")).toEqual([classes.all.find(({ name, part }) => name === "gfx::Square" && part === "Named")!.table!]);
});

test("without RTTI, nothing says the bases, and each table ends where the next one starts", async () => {
  const image = await withPdb("shapes.dll");
  expect(show(await open(image, await bytesOf("shapes.dll")))).toEqual([["Square for Named", null, ["Named::name"]], ["Square for Shape", null, ["Square::area"]]]);
});

test("a table ends where something has the address of the next thing, and not where the code reads a function", async () => {
  const bytes = await bytesOf("classes.dll");
  const image = await withPdb("classes.dll");
  const functionsOf = ({ classes }: OpenImage, wanted: string) => classes.all.find(({ name }) => name === wanted)!.virtual.length;
  const opened = await open(image, bytes);
  const second = address(opened.classes.all.find(({ name }) => name === "Named")!.table! + 8n);
  const offset = opened.memory.offsetOf(second)!;
  expect(Array.from(opened.functions.referencesTo(offset, offset + 1), ({ from }) => opened.names.ofFunction(opened.code.addressOf(from)))).toEqual(["letters"]);
  expect(functionsOf(opened, "Named")).toBe(2);
  const pointer = { ...image.pointers[0]!, to: second };
  expect(functionsOf(await open({ ...image, pointers: [...image.pointers, pointer] }, bytes), "Named")).toBe(1);
  const symbol = { ...image.symbols.find(({ kind }) => kind === "data")!, name: "next", sourceName: "next", address: second };
  expect(functionsOf(await open({ ...image, symbols: [...image.symbols, symbol] }, bytes), "Named")).toBe(1);
});

test("damaged RTTI gives what the rest says", async () => {
  const bytes = await bytesOf("classes.dll");
  const image = await withPdb("classes.dll");
  const { symbols } = image;
  const at = (name: string, distance: bigint) => address(symbols.find((symbol) => symbol.name === name)!.address + distance);
  const classesWith = async (place: Address, value: number) => (await open(imageOf(bytes), changed(bytes, place, value))).classes.all;
  const names = async (place: Address, value: number) => (await classesWith(place, value)).filter(({ name }) => name === "Window").map(({ bases, part, table }) => ({ bases, part, hasTable: table !== null }));
  // The locator does not have its own address, so it is not one.
  expect(await names(at("??_R4Window@@6B0@@", 20n), 1)).toEqual([{ bases: ["Named"], part: null, hasTable: true }]);
  const unknown = [{ bases: null, part: null, hasTable: true }, { bases: null, part: null, hasTable: true }];
  for (const count of [0, 1, 3, 0x7fffffff, 0xffffffff]) expect(await names(at("??_R3Window@@8", 8n), count)).toEqual(unknown);
  for (const place of [0, 0x7fffffff]) expect(await names(at("??_R3Window@@8", 12n), place)).toEqual(unknown);
  for (const contained of [2, 0xffffffff]) expect(await names(at("??_R1A@73FA@Named@@8", 4n), contained)).toEqual(unknown);
  expect((await classesWith(at("??_R0?AVWindow@@@8", 16n), 0)).filter(({ part }) => part === "Window")).toEqual([]); // it has no name
  // The symbols still say the bases of the tables.
  const { classes } = await open(image, changed(bytes, at("??_R3Window@@8", 8n), 0));
  expect(classes.all.filter(({ name }) => name === "Window").map(({ bases, part }) => ({ bases, part }))).toEqual([{ bases: null, part: "Window" }, { bases: null, part: "Named" }]);
  // The type of the locator is not the one of its hierarchy.
  const thrown = Number(at("??_R0?AUThrown@@@8", 0n) - imageOf(bytes).mappings[0]!.address);
  expect((await classesWith(at("??_R4Plain@@6B@", 12n), thrown)).find(({ name }) => name === "Thrown")).toMatchObject({ bases: null });
});

test("bases that say that they have each other do not take forever", async () => {
  const image = await withPdb("classes.dll");
  const start = image.mappings[0]!.address;
  const at = (name: string, distance: bigint) => address(image.symbols.find((symbol) => symbol.name === name)!.address + distance);
  const code = image.sections.find(({ name }) => name === ".text")!.address!;
  let bytes: Uint8Array = await bytesOf("classes.dll");
  const write = (place: Address, value: number) => { bytes = changed(bytes, place, value); };
  // `Window` has 99 bases. Half of the first ones say that they have the next 20, and the others the next one.
  const [root, many, one, none] = ["??_R1A@?0A@EA@Window@@8", "??_R1A@73FA@Named@@8", "??_R1A@?0A@EA@Named@@8", "??_R1A@?0A@EA@Plain@@8"] as const;
  write(at("??_R3Window@@8", 8n), 100);
  write(at("??_R3Window@@8", 12n), Number(code - start));
  for (const [name, contained] of [[root, 99], [many, 20], [one, 1]] as const) write(at(name, 4n), contained);
  for (let index = 0; index < 100; index++) write(address(code + 4n * BigInt(index)), Number(at(index === 0 ? root : index >= 79 ? none : index % 2 ? many : one, 0n) - start));
  expect((await open(imageOf(bytes), bytes)).classes.all.find(({ name }) => name === "Window")).toMatchObject({ bases: null });
});
