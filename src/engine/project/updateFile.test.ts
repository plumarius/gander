import { afterAll, expect, test } from "bun:test";
import { copyFile, mkdtemp, rename as moveFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { address, hex } from "../../shared/index.ts";
import { type Author, comment, rename } from "../edits/edit.ts";
import type { Edit } from "../edits/editFile.ts";
import { markFunction } from "../edits/mark.ts";
import { correctReturns, correctStart, correctTargets } from "../corrections/correct.ts";
import { declare, loadDeclarations } from "../declarations/declare.ts";
import type { OpenImage } from "../openImage.ts";
import type { Folders } from "../storage/folders.ts";
import { openFile } from "../storage/openFile.ts";
import { addFiles } from "./addFiles.ts";
import { discardEdits, restoreEdits } from "./discardEdits.ts";
import { earlierEdits } from "./earlierEdits.ts";
import { openVersion } from "./keptVersions.ts";
import { makeProject, NO_OPTIONS, openProject } from "./project.ts";
import { candidateTexts, type UnplacedEdit, updateFile } from "./updateFile.ts";

const temporary = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(temporary, { recursive: true }));
const FIXTURES = join(import.meta.dir, "../../../tests/fixtures/elf");
const USER: Author = { by: "user", reason: null };
const at = (text: string) => address(BigInt(text));

const good = <T>(result: T | { problem: string }): T => {
  if (typeof result === "object" && result !== null && "problem" in result) throw new Error(result.problem);
  return result as T;
};

/** A project with the old version of a program. `build` puts another file in its place. */
async function start(name: string) {
  const folder = join(temporary, name, "project");
  const folders: Folders = { data: join(temporary, name, "data"), cache: join(temporary, name, "cache") };
  good(makeProject(folder, NO_OPTIONS));
  const file = join(folder, "tool.so");
  const build = (version: string) => copyFile(join(FIXTURES, version), file);
  const project = () => good(openProject(folder));
  const add = async () => good(await addFiles(project(), [file], NO_OPTIONS, false, folders));
  await build("rebuilt-old.so");
  await add();
  const open = async () => {
    const { image } = good(await openFile(file, folders, project()));
    for (const _ of image.functions.discover());
    return image;
  };
  const update = async (to = file) => {
    const { moved, left, diagnostics } = good(await updateFile(project(), project().files[0]!, to, folders));
    return { moved, diagnostics, left: left.map(({ edit, why, candidates }) => [edit.kind, edit.value, why, ...candidates.map(({ address }) => hex(address))]) };
  };
  return { folder, folders, build, add, open, update, project };
}

const texts = (edits: readonly Edit[]) => edits.map((edit) => `${edit.kind === "type" ? edit.name : hex(edit.address)} ${edit.value}`);

function edit(image: OpenImage, names: Record<string, string>, comments: Record<string, string> = {}) {
  for (const [place, name] of Object.entries(names)) good(rename(image, at(place), name, USER));
  for (const [place, text] of Object.entries(comments)) good(comment(image, at(place), text, USER));
}

test("the edits go to the same function of the new version, and the others say where to look", async () => {
  const { build, open, update } = await start("moves");
  const old = await open();
  edit(old,
    { "0x1110": "checksum", "0x1150": "first_limit", "0x1170": "other_limit", "0x1190": "parse", "0x1290": "close_old", "0x4060": "total" },
    { "0x1114": "in equal code", "0x11be": "in changed code", "0x119e": "at the change", "0x2000": "a text" });
  good(markFunction(old, at("0x1110"), "reviewed", USER));
  good(markFunction(old, at("0x1190"), "reviewed", { by: "agent", reason: "read it all" }));
  good(rename(old, at("0x12c0"), "undone", USER));
  old.edits.undo("user");

  await build("rebuilt-new.so");
  expect(await update()).toEqual({
    moved: 8, diagnostics: [],
    left: [
      ["name", "other_limit", "another function had the same code", "0x11c0"],
      ["name", "close_old", "its code changed", "0x1310"], // it is gone, and that is one like it
      ["comment", "at the change", "the code around it changed", "0x11e0"],
      ["mark", "reviewed", "the code changed after somebody read it", "0x11e0"],
    ],
  });
  const next = await open();
  expect(texts(next.edits.history)).toEqual(["0x1160 checksum", "0x11a0 first_limit", "0x11e0 parse", "0x4060 total", "0x1164 in equal code", "0x1217 in changed code", "0x200e a text", "0x1160 reviewed"]);
  expect(next.edits.history[0]!.time).toBe(old.edits.history[0]!.time);
});

test("a name that the user gives to a function brings its other edits", async () => {
  const { build, open, update } = await start("again");
  edit(await open(), { "0x12c0": "close_new" }, { "0x12c0": "about it" });
  await build("rebuilt-new.so");
  expect(await update()).toMatchObject({ moved: 0, left: [["name", "close_new", "its code changed", "0x1310"], ["comment", "about it", "its code changed", "0x1310"]] });
  edit(await open(), { "0x1310": "close_new" });
  expect(await update()).toMatchObject({ moved: 1, left: [] });
  expect((await open()).edits.comments.get(at("0x1310"))!.value).toBe("about it");
});

test("what the user did in a newer version stays as it is", async () => {
  const { build, add, open, update } = await start("newer");
  edit(await open(), { "0x1110": "checksum", "0x1190": "parse" });
  await build("rebuilt-new.so");
  await add();
  edit(await open(), { "0x11e0": "parse_header" });
  const lost = ["name", "parse", "the new version has another name there, or had one", "0x11e0"];
  expect(await update()).toMatchObject({ moved: 1, left: [lost] });
  const { edits } = await open();
  expect([...edits.names.values()].map(({ value }) => value).toSorted()).toEqual(["checksum", "parse_header"]);
  edits.undo("user");
  expect(await update()).toMatchObject({ moved: 0, left: [lost] });
  expect((await open()).edits.names.size).toBe(1);

  await build("rebuilt-old.so"); // the version before is the new one now
  await update();
  expect(texts([...(await open()).edits.names.values()])).toEqual(["0x1110 checksum", "0x1190 parse"]);
});

test("the new version can be at another path, and takes the place of the old one", async () => {
  const { folder, folders, open, update, project } = await start("elsewhere");
  edit(await open(), { "0x1110": "checksum" });
  const next = join(project().folder, "next.so");
  await writeFile(next, "not a program");
  await expect(update(next)).rejects.toThrow();
  await copyFile(join(FIXTURES, "rebuilt-new.so"), next);
  await addFiles(project(), [next], NO_OPTIONS, false, folders); // it can be in the list already
  expect(await update(next)).toMatchObject({ moved: 1 });
  expect(project().files).toMatchObject([{ path: next, earlier: [expect.any(String)] }]);
  expect([...new Bun.Glob("versions/*.zst").scanSync(folder)]).toHaveLength(2);
});

test("a discarded edit waits no more, and stays in its version", async () => {
  const { build, open, update, project } = await start("discard");
  edit(await open(), { "0x12c0": "first" });
  edit(await open(), { "0x12c0": "close_new" }, { "0x12c0": "about it" });
  await build("rebuilt-new.so");
  await update();
  const waiting = () => earlierEdits(project(), project().files[0]!).flatMap(({ edits }) => edits);
  const [name, about] = waiting();
  expect(discardEdits(project(), [name!.id, 99])).toEqual({ problem: "no edit with the number 99 waits for a place" });
  expect(waiting()).toHaveLength(2);
  expect(discardEdits(project(), [name!.id])).toMatchObject([{ edit: { value: "close_new" } }]);
  expect(await update()).toMatchObject({ moved: 0, left: [["comment", "about it", "its code changed", "0x1310"]] }); // and not the name before it
  expect(restoreEdits(project(), project().files[0]!)).toBe(1);
  expect(waiting()).toEqual([name!, about!]);
  good(discardEdits(project(), [name!.id, about!.id]));
  await build("rebuilt-old.so");
  await update();
  expect(texts([...(await open()).edits.names.values()])).toEqual(["0x12c0 close_new"]);
});

test("a file that only moved stays in the project", async () => {
  const { folder, open, update, project } = await start("onlyMoved");
  edit(await open(), { "0x1110": "checksum" });
  const next = join(project().folder, "next.so");
  await moveFile(join(folder, "tool.so"), next);
  expect(await update(next)).toMatchObject({ moved: 0, left: [] });
  expect(project().files).toMatchObject([{ path: next, earlier: [] }]);
});

test("an old version for Windows keeps the names of its PDB, which are not in the file", async () => {
  const { folder, folders, project } = await start("windows");
  for (const name of ["shapes.dll", "shapes.pdb"]) await copyFile(join(FIXTURES, "../pe", name), join(folder, name));
  good(await addFiles(project(), [join(folder, "shapes.dll")], NO_OPTIONS, false, folders));
  await rm(join(folder, "shapes.pdb"));
  const old = await openVersion(folder, project().files.find(({ path }) => path.endsWith(".dll"))!.hash, folders);
  expect(old!.names.find("Shape::next")).toHaveLength(1);
});

test("without a copy of the old version there is nothing to compare", async () => {
  const { folder, build, open, update } = await start("noCopy");
  const image = await open();
  edit(image, { "0x1110": "checksum" });
  const [version] = [...new Bun.Glob("versions/*.zst").scanSync(folder)];
  await writeFile(join(folder, version!), "damaged");
  await build("rebuilt-new.so");
  expect(await update()).toMatchObject({ moved: 0, left: [], diagnostics: [{ problem: expect.stringContaining("no copy of it") }] });
});

test.skipIf(!Bun.which("zig"))("the declarations go too, and the next command does not need the compiler", async () => {
  const { build, open, update } = await start("declarations");
  const old = await open();
  good(await declare(old, "struct packet { unsigned char kind[2]; };", null, USER));
  good(await declare(old, "int parse(struct packet *p, int n)", at("0x1190"), USER));
  await build("rebuilt-new.so");
  expect(await update()).toMatchObject({ moved: 2, left: [], diagnostics: [] });
  const compiler = process.env.GANDER_CC;
  process.env.GANDER_CC = "/nothing";
  try {
    const next = await open();
    expect(await loadDeclarations(next)).toBeNull();
    expect(next.signatures.textAt(at("0x11e0"))).toBe("int sub_11e0(packet *p, int n)");
  } finally {
    if (compiler === undefined) delete process.env.GANDER_CC;
    else process.env.GANDER_CC = compiler;
  }
});

test("candidates with the same name also say their addresses", () => {
  const candidates = [{ address: at("0x10"), where: "init" }, { address: at("0x20"), where: "init" }, { address: at("0x30"), where: "main" }];
  expect(candidateTexts({ candidates } as unknown as UnplacedEdit)).toEqual(["init 0x10", "init 0x20", "main"]);
});

test("corrections go to the new version first, and then the names of what they make", async () => {
  const { build, open, update } = await start("corrections");
  const old = await open();
  good(correctReturns(old, at("0x1030"), "never", USER)); // printf
  good(correctStart(old, at("0x1120"), true, USER));
  good(correctTargets(old, at("0x106f"), { kind: "addresses", addresses: [at("0x1110")] }, USER));
  good(correctTargets(old, at("0x10b0"), { kind: "addresses", addresses: [at("0x1170")] }, USER)); // the new version has this function twice
  const corrected = await open();
  edit(corrected, { "0x1120": "loop" });
  expect(corrected.functions.neverReturns({ kind: "function", address: at("0x1030") })).toBe(true);

  await build("rebuilt-new.so");
  expect(await update()).toEqual({ moved: 4, diagnostics: [], left: [["targets", "0x1170", "a target has no sure place", "0x10b0"]] });
  const next = await open();
  expect(next.edits.corrected.map(({ kind, address, value }) => [kind, hex(address), value])).toEqual([["targets", "0x106f", "0x1160"], ["start", "0x1170", "yes"], ["returns", "0x4000", "never"]]);
  expect([next.names.ofFunction(at("0x1170")), next.functions.has(at("0x1170"))]).toEqual(["loop", true]);
});
