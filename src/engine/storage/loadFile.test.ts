import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadFile } from "./loadFile.ts";

const FIXTURES = join(import.meta.dir, "../../../tests/fixtures/pe");
let folder: string;
beforeAll(async () => { folder = await mkdtemp(join(tmpdir(), "gander-pdb-")); });
afterAll(() => rm(folder, { recursive: true }));

test("the names come from the PDB that is next to the program, with any case and with the name of either", async () => {
  const program = join(folder, "Renamed.dll");
  await copyFile(join(FIXTURES, "shapes.dll"), program);
  const read = async () => {
    const loaded = await loadFile(program, await Bun.file(program).bytes());
    if (loaded.kind !== "loaded") throw new Error(loaded.reason);
    return { count: loaded.image.symbols.length, problems: loaded.image.diagnostics };
  };
  expect(await read()).toEqual({ count: 1, problems: [{ part: "shapes.pdb", problem: "it has the names of the functions, and it is not next to the file" }] });
  for (const name of ["SHAPES.pdb", "renamed.PDB"]) {
    await copyFile(join(FIXTURES, "shapes.pdb"), join(folder, name));
    expect(await read()).toEqual({ count: 13, problems: [] });
    await rm(join(folder, name));
  }
  // A PDB of another build can be there too.
  await Bun.write(join(folder, "shapes.pdb"), "");
  await copyFile(join(FIXTURES, "shapes.pdb"), join(folder, "renamed.pdb"));
  expect(await read()).toEqual({ count: 13, problems: [] });
  // Somebody can read the files of this folder, and not their names.
  await chmod(folder, 0o311);
  expect(await read().finally(() => chmod(folder, 0o755))).toMatchObject({ count: 1 });
});
