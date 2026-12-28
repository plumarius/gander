import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../decoder/index.ts";
import { type Import, type ImportLibrary, loadImage, readDebugInfo } from "../loaders/index.ts";
import { address, hex } from "../shared/index.ts";
import type { Edit } from "./edits/editFile.ts";
import { analyzeImage } from "./openImage.ts";
import { findRoutes } from "./routes/findRoutes.ts";
import { locate } from "./session/place.ts";
import { findUses } from "./uses/findUses.ts";
import { moveEdits } from "./versions/moveEdits.ts";

const from = (library: string, version = "1"): ImportLibrary => ({ kind: "named", library, version });

/** The fixture `hello`, whose imports `strtol` and `strlen` have one name here. */
async function open(strtol: ImportLibrary, strlen: ImportLibrary, name = "size") {
  const bytes = await Bun.file(join(import.meta.dir, "../../tests/fixtures/elf/hello")).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  const change = (imported: Import) => {
    const library = { strtol, strlen }[imported.name];
    return library ? { ...imported, name, sourceName: name, from: library } : imported;
  };
  const image = { ...loaded.image, imports: loaded.image.imports.map(change) };
  return analyzeImage(await openDecoder(), image, await readDebugInfo(image, bytes), bytes);
}

// The slots of the two, from llvm-readelf -r.
const STRTOL = 0x1002928n;
const STRLEN = 0x1002930n;

test("two imports with one name are two things", async () => {
  const same = await open(from("a.so"), from("b.so"));
  const stubs = same.names.find("size");
  expect(stubs.map((at) => same.functions.importAt(at)!.slots)).toEqual([[STRTOL], [STRLEN]] as never);
  expect([...same.names.all()].filter(([name]) => name === "size").flatMap(([, places]) => places)).toEqual(stubs);
  const usesOf = stubs.map((at) => findUses(same, locate(same, at)!).map((use) => hex(use.from)));
  expect(usesOf).toEqual([["0x10016ed"], ["0x1001706"]]);
});

test("each import with the name of an input has its routes", async () => {
  const opened = await open(from("a.so"), from("b.so"), "read");
  const strlenUser = opened.functions.startOf(address(0x1001706n))!;
  expect(findRoutes(opened, strlenUser, null).routes.map(({ from, toSource }) => [from.kind, toSource.map(({ at }) => hex(at))])).toContainEqual(["import", ["0x1001706"]]);
});

test("the correction of an import goes to the one of the same library and version", async () => {
  const old = await open(from("a.so", "1"), from("a.so", "2"));
  const movedTo = async (...now: Parameters<typeof open>) => {
    const edit = { kind: "returns", address: STRLEN, value: "no", by: "user", reason: null } as unknown as Edit;
    return moveEdits([edit], old, await open(...now)).moved.map((moved) => moved.kind !== "type" && moved.address);
  };
  expect(await movedTo(from("a.so", "1"), from("a.so", "2"))).toEqual([STRLEN] as never);
  expect(await movedTo(from("b.so", "2"), from("a.so", "3"))).toEqual([STRLEN] as never);
  // The function is in another library now.
  expect(await movedTo(from("b.so", "2"), from("c.so", "2"))).toEqual([STRTOL] as never);
});
