import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { type ImageSymbol, type Import, type ImportLibrary, loadImage, readDebugInfo } from "../../loaders/index.ts";
import { address } from "../../shared/index.ts";
import { describeValues } from "../inference/describeValues.ts";
import { analyzeImage } from "../openImage.ts";
import { loadFile } from "../storage/loadFile.ts";
import { findLibcImports, readLibc } from "./libc.ts";

/** With its PDB. */
async function openShapes(change: (symbols: readonly ImageSymbol[]) => readonly ImageSymbol[] = (symbols) => symbols) {
  const path = join(import.meta.dir, "../../../tests/fixtures/pe/shapes.dll"); // built from shapes.cpp
  const bytes = await Bun.file(path).bytes();
  const loaded = await loadFile(path, bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return analyzeImage(await openDecoder(), { ...loaded.image, symbols: change(loaded.image.symbols) }, await readDebugInfo(loaded.image, bytes), bytes);
}

async function open(name: string) {
  const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf", name)).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return analyzeImage(await openDecoder(), loaded.image, await readDebugInfo(loaded.image, bytes), bytes, { libraryTypes: await readLibc() });
}
const imported = (name: string, library: string | null): Import => ({
  name, sourceName: name, kind: "function", optional: false, slots: [], from: (library === null ? { kind: "any" } : { kind: "named", library, version: "V" }) satisfies ImportLibrary,
});

test("an import of libc has the signature of its header, and other functions have theirs", async () => {
  const { signatures, names, image } = await open("hello");
  expect(signatures.textAt(names.find("fprintf")[0]!)).toBe("int fprintf(FILE *restrict stream, const char *restrict format, ...)");
  expect(signatures.textAt(names.find("missing")[0]!)).toBeNull();
  const glibc = image.imports.find(({ name }) => name === "strlen")!;
  const nameOf = (name: string) => signatures.ofImport({ ...glibc, name })?.function.parameters.map(({ name }) => name);
  expect(nameOf("__isoc99_sscanf")).toEqual(["s", "format"]);
  expect(nameOf("__memcpy_chk")).toEqual(["dest", "src", "n", "dest_size"]);
  expect(nameOf("__newlocale")).toEqual(["category_mask", "locale", "base"]);
});

test("a stub has the signature of the function behind it", async () => {
  const { signatures } = await open("network.so");
  expect(signatures.textAt(address(0x19f0n))).toBe("int dial(const char *host, const char *port)");
});

test("a function of another library with the name of one of libc is not the one of libc", () => {
  const strlen = imported("strlen", "libc.so.6");
  const error = imported("error", "libmine.so.1");
  const unknown = imported("error", null);
  const glibc = findLibcImports([strlen, error, unknown]);
  expect([strlen, error, unknown].map(glibc)).toEqual([true, false, false]);
  // The files for musl do not say it for any import.
  expect(findLibcImports([unknown])(unknown)).toBe(true);
});

test("a name of Microsoft is the signature of its function, also of an import", async () => {
  const { signatures, names } = await openShapes();
  const textOf = (name: string) => signatures.textAt(names.find(name)[0]!);
  expect(["Shape::copyTo", "Shape::add", "Square::area", "operator delete", "useAll"].map(textOf)).toEqual([
    "Large Shape::copyTo(Shape *this, Point *)", "int Shape::add(Point *, const Point &)", "int Square::area(const Square *this)", "void operator delete(void *, unsigned long long)", null,
  ]);
  // Nothing says how large a Point is, so the arguments can be in two places.
  expect(textOf("Shape::mix")).toBe("Point Shape::mix(float, Shape *, Point *)");
  expect(signatures.at(names.find("Shape::mix")[0]!)).toBeNull();
  expect(signatures.textOfImport({ ...imported("?find@Table@@QEBAPEBDH@Z", "tables.dll"), sourceName: "Table::find" })).toBe("const char *Table::find(const Table *this, int)");
});

test("the calls of a function whose name has its types have all the arguments, without the place for the result", async () => {
  const open = await openShapes();
  const entry = open.functions.at(open.names.find("useAll")[0]!);
  if (entry?.kind !== "code") throw new Error("it has no code");
  const texts = [...describeValues(open, entry).arguments.values()].map((texts) => texts.join(", "));
  expect(texts).toEqual(["&var_48, arg1", "?, &var_48, arg1", "&var_48", "arg1, arg1"]);
});

test("functions with equal code can be at one address, and then their names must say the same types", async () => {
  const withOther = async (name: string) => {
    const { signatures, names } = await openShapes((symbols) => [...symbols, { ...symbols.find(({ sourceName }) => sourceName === "Shape::add")!, name, sourceName: "other" }]);
    return signatures.textAt(names.find("Shape::add")[0]!);
  };
  expect(await withOther("?other@@YAHPEAUPoint@@AEBU1@@Z")).toBe("int other(Point *, const Point &)"); // the first name in order
  expect(await withOther("?other@@YAHPEAUPoint@@@Z")).toBeNull();
  expect(await withOther("written_in_c")).toBeNull();
});

test("the constructor of a class with a virtual base gets a number that its name does not say", async () => {
  const isPlaced = async (table: string) => {
    const { signatures, names } = await openShapes((symbols) => [
      ...symbols.map((symbol) => (symbol.sourceName === "Shape::add" ? { ...symbol, name: "??0?$Stream@D@@QEAA@PEAD@Z", sourceName: "Stream<char>::Stream<char>" } : symbol)),
      { ...symbols.find(({ kind }) => kind === "data")!, name: table, sourceName: "table" },
    ]);
    const [start] = names.find("Stream<char>::Stream<char>");
    expect(signatures.textAt(start!)).toBe("void Stream<char>::Stream<char>(Stream<char> *this, char *)");
    return signatures.at(start!) !== null;
  };
  expect(await isPlaced("??_8?$Stream@D@@7B@")).toBe(false);
  expect(await isPlaced("??_8?$Other@D@@7B@")).toBe(true);
});

test("the brackets of a pointer to an array are there also when the array is `const`", async () => {
  const { signatures } = await openShapes();
  expect(signatures.textOfImport(imported("?print@@YAXAEAY05$$CBDQEAY03$$CBH@Z", "tables.dll"))).toBe("void ?print@@YAXAEAY05$$CBDQEAY03$$CBH@Z(const char (&)[6], const int (*const)[4])");
});

test("what somebody declared goes before the name, also for the stub of an import", async () => {
  const open = await openShapes();
  const start = open.names.find("Shape::add")[0]!;
  const named = open.signatures.at(start)!;
  const declared = { ...named.function, variadic: true };
  open.declarations.replace("test", { functions: new Map([[start, { by: "agent", function: declared }]]), headers: new Map(), types: named.types, written: new Set() });
  expect(open.signatures.textAt(start)).toBe("int Shape::add(Point *, const Point &, ...)");
  open.functions.importAt = () => imported("?find@Table@@QEBAPEBDH@Z", "tables.dll");
  expect(open.signatures.at(start)!.origin).toBe("agent");
});
