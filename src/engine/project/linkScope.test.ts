import { afterAll, beforeAll, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadImage } from "../../loaders/index.ts";
import { address } from "../../shared/index.ts";
import { LinkScope } from "./linkScope.ts";

const FIXTURES = join(import.meta.dir, "../../../tests/fixtures/elf/project");
let root: string;
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), "gander-links-")); });
afterAll(() => rm(root, { recursive: true }));

async function linksOf(program: string, places: string[], of = program) {
  const scope = await LinkScope.open(program, places);
  const loaded = loadImage(await Bun.file(of).bytes());
  if ("problem" in scope || loaded.kind === "unsupported") throw new Error("the fixture does not open");
  return Object.fromEntries(loaded.image.imports.map((imported) => [imported.name, scope.link(imported)]));
}

/** An empty folder for the root of a system, with the program alone in `bin`. */
async function system(name: string) {
  const folder = join(root, name);
  await cp(join(FIXTURES, "app"), join(folder, "bin/app"));
  await mkdir(join(folder, "lib"));
  return { folder, app: join(folder, "bin/app"), greet: (path: string) => cp(join(FIXTURES, "libgreet.so.1"), join(folder, path)) };
}

test("each import goes to its version of a function in a library", async () => {
  const path = join(FIXTURES, "libgreet.so.1");
  const app = join(FIXTURES, "app");
  expect(await linksOf(app, [])).toMatchObject({
    greet: { kind: "linked", target: { path, address: 0x1410n } },
    count: { kind: "linked", target: { path: join(FIXTURES, "libcount.so"), address: 0x1350n } },
    missing: { kind: "libraryNotFound", libraries: ["libmissing.so"] },
    depth: { kind: "noAddress", path },
  });
  // The same name, with the version for old programs.
  expect(await linksOf(app, [], join(FIXTURES, "libcount.so"))).toMatchObject({ greet: { kind: "linked", target: { path, address: 0x1400n } } });
});

test("an export that no library has is not the same as a library that is not there", async () => {
  const { folder, app, greet } = await system("complete");
  await greet("lib/libgreet.so.1");
  await cp(join(FIXTURES, "libcount.so"), join(folder, "lib/libcount.so"));
  await cp(join(FIXTURES, "libcount.so"), join(folder, "lib/libmissing.so"));
  expect((await linksOf(app, [folder])).missing).toEqual({ kind: "exportNotFound" });
});

test("in Windows only the library of an import gives it, or the one that this library names, and the case of a name does not matter", async () => {
  const folder = join(FIXTURES, "../../pe");
  const links = join(folder, "links");
  expect(await linksOf(join(folder, "library.dll"), [links])).toMatchObject({
    open_log: { kind: "linked", target: { path: join(links, "store.dll"), address: 0x180001000n } },
    "#7": { kind: "linked", target: { path: join(links, "Log.dll"), address: 0x180001000n } }, // there it also has a name
    late: { kind: "libraryNotFound", libraries: ["late.dll"] },
  });

  // Windows looks for the name of the file, and inside this one says log_release.dll.
  const scope = await LinkScope.open(join(links, "Log.dll"), []);
  const loaded = loadImage(await Bun.file(join(folder, "library.dll")).bytes());
  if ("problem" in scope || loaded.kind === "unsupported") throw new Error("the fixture does not open");
  expect(loaded.image.imports.map((imported) => scope.exportAddress(imported))).toEqual([null, address(0x180001000n), null, null]);
});

test("a link in the root of a system does not leave it", async () => {
  const { folder, app, greet } = await system("links");
  expect((await linksOf(app, [folder])).greet).toEqual({ kind: "libraryNotFound", libraries: ["libgreet.so.1"] });
  await mkdir(join(folder, "opt"));
  await greet("opt/greet");
  await symlink("/opt/greet", join(folder, "lib/libgreet.so.1"));
  await symlink("../../../../lib/libgreet.so.1", join(folder, "opt/libgreet.so.1"));
  await symlink("circle", join(folder, "lib/circle"));
  await symlink("..", join(folder, "lib/up"));
  expect((await linksOf(app, [folder])).greet).toMatchObject({ kind: "linked", target: { path: join(folder, "opt/greet") } });
});

test("the user chooses between different files with the same name", async () => {
  const { folder, app, greet } = await system("many");
  await greet("lib/libgreet.so.1");
  await greet("copy/libgreet.so.1");
  await writeFile(join(folder, "bin/libgreet.so.1"), "not a library");
  expect((await linksOf(app, [folder])).greet).toMatchObject({ kind: "linked" });

  await cp(join(FIXTURES, "../../pe/links/store.dll"), join(folder, "windows/libgreet.so.1")); // of another system, so it is not one
  expect((await linksOf(app, [folder])).greet).toMatchObject({ kind: "linked" });

  const other = join(folder, "other/libgreet.so.1");
  await cp(join(FIXTURES, "libcount.so"), other);
  const link = (await linksOf(app, [folder])).greet;
  if (link?.kind !== "ambiguous") throw new Error(`${link?.kind} and not ambiguous`);
  expect(link.candidates).toContain(other);
  expect(link.candidates).toHaveLength(2);
  const chosen = join(folder, "lib/libgreet.so.1");
  expect((await linksOf(app, [folder, chosen])).greet).toMatchObject({ kind: "linked", target: { path: chosen } });
});

test("a file of a crash log is one of the libraries, or another file of the folders", async () => {
  const { folder, app, greet } = await system("modules");
  await greet("lib/libgreet.so.1");
  await cp(join(FIXTURES, "../crash"), join(folder, "lib/plugin.so"));
  const scope = await LinkScope.open(app, [folder]);
  if ("problem" in scope) throw new Error(scope.problem);
  const find = (name: string, buildId: string | null = null) => scope.findModule({ path: `/somewhere/${name}`, offset: null, buildId });
  expect(await find("libgreet.so.1")).toEqual({ kind: "found", path: join(folder, "lib/libgreet.so.1") });
  const plugin = join(folder, "lib/plugin.so"); // the program does not name it
  const loaded = loadImage(await Bun.file(plugin).bytes());
  const buildId = loaded.kind === "loaded" ? loaded.image.buildId : null;
  expect(await find("plugin.so", buildId)).toEqual({ kind: "found", path: plugin });
  expect(await find("plugin.so", "00")).toEqual({ kind: "otherVersion", path: plugin });
  expect(await find("nothing.so")).toEqual({ kind: "libraryNotFound", libraries: ["nothing.so"] });
});
