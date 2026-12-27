import { expect, test } from "bun:test";
import { join } from "node:path";
import { hex } from "../../shared/index.ts";
import { loadImage } from "../loadImage.ts";
import { addPublicNames } from "./publicNames.ts";

// Built from shapes.cpp.
const folder = join(import.meta.dir, "../../../tests/fixtures/pe");
const pdb = await Bun.file(join(folder, "shapes.pdb")).bytes();
async function imageOf(name: string) {
  const loaded = loadImage(await Bun.file(join(folder, name)).bytes());
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return loaded.image;
}
const shapes = await imageOf("shapes.dll");

test("a PDB gives names to the functions and to the data", async () => {
  const { symbols, functionHints, diagnostics } = await addPublicNames(shapes, "shapes.pdb", pdb);
  expect(diagnostics).toEqual([]);
  expect(symbols.map(({ address, kind, table, sourceName }) => `${hex(address)} ${kind} ${table} ${sourceName}`).sort()).toEqual([
    "0x180001000 function dynamic useAll", // the export, and not again
    "0x1800010c0 function static operator delete",
    "0x1800010d0 function static Shape::copyTo",
    "0x1800010f0 function static Shape::mix",
    "0x180001110 function static Shape::add",
    "0x180001120 function static Named::name",
    "0x180001130 function static Square::area",
    "0x180001140 function static Shape::next",
    "0x180002000 data static __real@40200000",
    "0x180002008 data static Square::`vftable'{for `Named'}",
    "0x180002010 data static Square::`vftable'{for `Shape'}",
    "0x180003000 data static Shape::next()::count",
    "0x180003004 data static _fltused",
  ]);
  expect(functionHints.filter(({ origin }) => origin === "symbol")).toHaveLength(8);
});

test("a PDB of another build gives nothing", async () => {
  const library = await imageOf("library.dll");
  const { symbols, diagnostics } = await addPublicNames(library, "shapes.pdb", pdb);
  expect(symbols).toEqual(library.symbols);
  expect(diagnostics.at(-1)).toEqual({ part: "shapes.pdb", problem: "it is from another build of the program, so gander does not use it" });
});

test("a damaged PDB gives a problem or fewer names, and never stops gander", async () => {
  for (const bytes of [new Uint8Array(), pdb.slice(0, 5000), new TextEncoder().encode("BSJB of .NET")]) {
    const { symbols, diagnostics } = await addPublicNames(shapes, "shapes.pdb", bytes);
    expect(symbols).toEqual(shapes.symbols);
    expect(diagnostics).toHaveLength(1);
  }
  let seed = 1;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  for (let run = 0; run < 200; run++) {
    const bytes = pdb.slice();
    for (let i = 0; i < 20; i++) bytes[random(bytes.length)] = random(256);
    await addPublicNames(shapes, "shapes.pdb", bytes);
  }
});
