import { afterAll, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Address, address } from "../../shared/index.ts";
import { type Author, rename } from "../edits/edit.ts";
import type { OpenImage } from "../openImage.ts";
import { describeIncoming } from "../spread/describeIncoming.ts";
import { spreadDeclarations } from "../spread/spread.ts";
import { createListing } from "../listing/listing.ts";
import { openFile } from "../storage/openFile.ts";
import { findTypes } from "../types/findTypes.ts";
import { declare, include, loadDeclarations, undeclare } from "./declare.ts";
import { writeSource } from "./writeSource.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));
const USER: Author = { by: "user", reason: null };
const AGENT: Author = { by: "agent", reason: "it reads a length" };
const TWICE = address(0x15e0n);
const CONN = "struct conn { int fd; char *buf; }";

/** `data`: the folder for the edits, so that each test has its own. */
async function open(data: string, name = "elf/values.so"): Promise<OpenImage> {
  const file = await openFile(join(import.meta.dir, "../../../tests/fixtures", name), { data: join(folder, data), cache: join(folder, "cache") });
  if ("problem" in file) throw new Error(file.problem);
  for (const _ of file.image.functions.discover());
  await loadDeclarations(file.image);
  return file.image;
}

const problemOf = (result: Awaited<ReturnType<typeof declare>>) => ("problem" in result ? result.problem : null);
const signatureAt = (image: OpenImage, at: Address) => image.signatures.textAt(at);
const signatureOf = (image: OpenImage) => signatureAt(image, TWICE);

test("a type comes after the ones that it needs whole, and a pointer needs none", () => {
  const types = new Map([["struct a", "struct a { struct b b; struct c *c; list_t list; }"], ["struct c", "struct c { struct a a; }"], ["struct b", "struct b { int x; }"], ["list_t", "typedef struct { struct a *first; } list_t"]]);
  const names = writeSource({ types, prototypes: new Map() }).matchAll(/#line 1 "(.*)"/g);
  expect(Array.from(names, ([, name]) => name)).toEqual(["struct b", "list_t", "struct a", "struct c"]);
});

test("without a compiler, or with an old one, the error says which one it needs and how to install it", async () => {
  const image = await open("compiler");
  const old = join(folder, "old-clang");
  await Bun.write(old, "#!/bin/sh\necho \"error: invalid value 'gnu23' in '-std=gnu23'\" >&2\nexit 1\n");
  await chmod(old, 0o755);
  try {
    for (const [compiler, problem] of [["no-such-compiler", "there is no no-such-compiler"], [old, "old-clang is too old"]] as const) {
      process.env.GANDER_CC = compiler;
      const said = problemOf(await declare(image, CONN, null, USER));
      expect(said).toContain(problem);
      expect(said).toContain("zig 0.13 or clang 18, or a newer one. Install zig with: ");
    }
  } finally {
    delete process.env.GANDER_CC;
  }
}, 180_000);

// Without the compiler, there is nothing to test.
describe.skipIf(!Bun.which("zig"))("with a compiler", () => {
  test("a declaration at a part that the compiler moved away is the one of its function", async () => {
    const image = await open("part", "elf/cold-stripped.so");
    const [update, part] = [address(0x1050n), address(0x1030n)];
    expect(problemOf(await declare(image, "int update(void *entry, int limit)", part, USER))).toBeNull();
    expect(signatureAt(image, update)).toBe("int update(void *entry, int limit)");
    expect(problemOf(await undeclare(image, part, USER))).toBeNull();
    expect([...image.edits.prototypes.keys()]).toEqual([]);
  }, 180_000);

  test("in a program for Windows, types have the sizes of Windows and arguments are where Windows puts them", async () => {
    const image = await open("windows", "pe/library.dll");
    const text = `struct pair { long long first, second; }; struct entry { struct entry *next; unsigned long used; int unknown; double weight; struct pair pair; };
      long long update(struct entry *entry, double weight, int used, struct pair pair, long long fifth, struct entry *sixth);`;
    expect(problemOf(await declare(image, text, null, USER))).toBeNull();
    const update = image.functions.at(image.names.find("update")[0]!)!;
    if (update.kind !== "code") throw new Error("it is a stub");
    const operands = createListing(image, update).flatMap((row) => (row.kind === "instruction" && row.meaning?.operand ? [row.meaning.operand] : []));
    expect(operands).toEqual(["arg_30", "arg_28", "entry->weight", "entry->used", "entry->pair", "sixth->used", "sixth->pair.first", "entry->pair.second"]);
  }, 180_000);

  test("the first declaration does not make zig build a libc", async () => {
    const cache = join(folder, "zig");
    process.env.GANDER_CC = `env ZIG_GLOBAL_CACHE_DIR=${cache} ZIG_LOCAL_CACHE_DIR=${cache} zig cc`;
    try {
      expect(problemOf(await declare(await open("first", "pe/library.dll"), "int update(void *entry)", null, USER))).toBeNull();
    } finally {
      delete process.env.GANDER_CC;
    }
    // One folder for the syntax and one for the object file. A libc has hundreds.
    expect((await readdir(join(cache, "o"))).length).toBeLessThan(10);
  }, 60_000);

  test("a declaration is there the next time without the compiler, and undo takes it back", async () => {
    const first = await open("next");
    expect(signatureOf(first)).toBe("int twice(int value)");
    expect(problemOf(await declare(first, `${CONN}; long twice(struct conn *c, ...)`, TWICE, USER))).toBeNull();
    expect(signatureOf(first)).toBe("long twice(conn *c, ...)"); // the user counts more than the debug information

    process.env.GANDER_CC = "no-such-compiler";
    try {
      const next = await open("next");
      expect(signatureOf(next)).toBe("long twice(conn *c, ...)");
      expect(problemOf(await declare(next, "struct other { int x; };", null, USER))).toContain("there is no no-such-compiler");
      next.edits.undo("user");
      expect(await loadDeclarations(next)).toEqual({ problem: expect.stringContaining("there is no no-such-compiler") }); // nobody compiled the type alone
      expect(signatureOf(next)).toBe("int twice(int value)");
    } finally {
      delete process.env.GANDER_CC;
    }
  }, 180_000);

  test("a text can use headers and types of before, and replace a type", async () => {
    const image = await open("types");
    expect(problemOf(await declare(image, "#include <netinet/in.h>\ntypedef struct peer { struct sockaddr_in at; } peer_t;", null, USER))).toBeNull();
    expect(problemOf(await declare(image, "enum mode { A = 3 };\nstruct conn { peer_t peer; enum mode mode; };", null, USER))).toBeNull();
    const sizeOf = (name: string) => findTypes(image.declarations.types!, name).map((type) => ("size" in type ? Number(type.size) : null));
    expect(findTypes(image.declarations.types!, "conn")[0]!.declared).toEqual({ file: "/declared/struct conn", line: 1 });
    expect([sizeOf("conn"), sizeOf("sockaddr_in")]).toEqual([[20], [16]]);
    expect(problemOf(await declare(image, "struct conn { peer_t peers[2]; };", null, USER))).toBeNull();
    expect(sizeOf("conn")).toEqual([32]);
    expect(problemOf(await undeclare(image, "peer_t", USER))).toContain("unknown type name 'peer_t'"); // conn needs it
    expect(image.edits.types.size).toBe(4);
  }, 180_000);

  test("a text that cannot be used says why, and nothing is written", async () => {
    const image = await open("refused");
    const problems = await Promise.all([
      "int twice(foo_t *x)", "int nobody(int)", "int number;", "struct conn { int fd", "int twice(int x) { return x; }", "#define X 1\nstruct a { int b[X]; };", "",
    ].map((text) => declare(image, text, null, USER).then(problemOf)));
    expect(problems).toEqual([
      "declaration:1:11: error: unknown type name 'foo_t'", "there is no function nobody. Say which address it has", expect.stringContaining("this is something else: int number"),
      expect.stringContaining("expected '}'"), "write only what twice takes and returns, without its code", "gander only keeps the #include lines of the preprocessor", "the text declares nothing",
    ]);
    expect(image.edits.history).toEqual([]);
  }, 180_000);

  test("the debug information counts more than an agent, and the user more than both", async () => {
    const image = await open("agent");
    await declare(image, "long twice(char *text)", TWICE, AGENT);
    expect(signatureOf(image)).toBe("int twice(int value)");
    await declare(image, "unsigned twice(unsigned n)", TWICE, USER);
    expect(signatureOf(image)).toBe("unsigned int twice(unsigned int n)");
    expect(problemOf(await declare(image, "long twice(char *text)", TWICE, AGENT))).toContain("the user already gave it the prototype");
  }, 180_000);

  test("a header gives types to the imports with its names, and says where each type is", async () => {
    const image = await open("header", "elf/device.so");
    const folder = join(import.meta.dir, "../../../tests/fixtures/headers");
    expect(problemOf(await include(image, "device.h", { folders: [], macros: [] }, USER))).toContain("'device.h' file not found");
    expect(problemOf(await include(image, "device.h", { folders: [folder], macros: [] }, USER))).toContain("define DEVICE_EVENTS");
    expect(problemOf(await include(image, "device.h", { folders: [folder], macros: ["DEVICE_EVENTS=int"] }, USER))).toBeNull();
    const imports = image.image.imports.flatMap((each) => image.signatures.textOfImport(each) ?? []);
    // A macro of the header breaks `device_reset`.
    expect(imports.sort()).toEqual(["device *device_open(const char *path)", "int device_listen(device *device, on_event call, ...)", "void device_close(device *device)"]);
    expect(findTypes(image.declarations.types!, "device_name").map((type) => type.declared)).toEqual([{ file: join(folder, "parts.h"), line: 1 }]);

    for (const _ of spreadDeclarations(image));
    const show = address(0x14c0n); // run gives it what device_open returned
    expect(describeIncoming(image, show).map(({ text }) => text)).toEqual(["device *, from device_open through run"]);

    // The name is enough for a function to be the one of the header, and that does not need the compiler.
    process.env.GANDER_CC = "no-such-compiler";
    try {
      for (const [author, origin] of [[AGENT, "agent"], [USER, "header"]] as const) {
        rename(image, show, "device_show", author);
        expect(await loadDeclarations(image)).toBeNull();
        expect(image.signatures.at(show)?.origin).toBe(origin);
        expect(signatureAt(image, show)).toBe("int device_show(device *device)");
        image.edits.undo(author.by);
      }
      expect(await loadDeclarations(image)).toBeNull();
      expect(signatureAt(image, show)).toBeNull();
    } finally {
      delete process.env.GANDER_CC;
    }

    expect(problemOf(await undeclare(image, "device.h", USER))).toBeNull();
    expect(image.signatures.textOfImport(image.image.imports.find(({ name }) => name === "device_open")!)).toBeNull();
    expect(problemOf(await include(image, join(folder, "device.h"), { folders: [], macros: ["DEVICE_EVENTS=int"] }, USER))).toBeNull(); // the folder of a file is known
  }, 180_000);
});
