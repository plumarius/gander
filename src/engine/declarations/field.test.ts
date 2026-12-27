import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { address } from "../../shared/index.ts";
import { openFile } from "../storage/openFile.ts";
import { declare } from "./declare.ts";
import { setField } from "./field.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));
const USER = { by: "user", reason: null } as const;
const TWICE = address(0x15e0n);

async function open(data: string, ...declarations: string[]) {
  const file = await openFile(join(import.meta.dir, "../../../tests/fixtures/elf/values.so"), { data: join(folder, data), cache: join(folder, "cache") });
  if ("problem" in file) throw new Error(file.problem);
  const { image } = file;
  for (const _ of image.functions.discover());
  for (const text of declarations) expect(await declare(image, text, text.includes("(") ? TWICE : null, USER)).not.toHaveProperty("problem");
  /** The text of the record after it, or the problem. */
  return async (record: string, offset: number, text: string) => {
    const result = await setField(image, record, offset, text, USER);
    return "problem" in result ? result.problem : result.map(({ value }) => value).join();
  };
}

// Without the compiler, there is nothing to test.
describe.skipIf(!Bun.which("zig"))("with a compiler", () => {
  test("a record that nobody described grows from the offsets that the code uses", async () => {
    const field = await open("grows", "long twice(struct conn *c)");
    expect(await field("conn", 0x10, "used")).toBe('say its type too, such as "long used"');
    expect(await field("conn", 0x10, "long used")).toBe("struct conn { char _0[16]; long used; }");
    expect(await field("conn", 8, "char *buf")).toBe("struct conn { char _0[8]; char *buf; long used; }");
    expect(await field("conn", 0, "int fd")).toBe("struct conn { int fd; char _4[4]; char *buf; long used; }");
    expect(await field("conn", 0x20, "struct server *owner")).toBe("struct conn { int fd; char _4[4]; char *buf; long used; char _18[8]; struct server *owner; }");
    expect(await field("conn", 0x18, "used_twice")).toBe('say its type too, such as "long used_twice"');
    expect(await field("conn", 0x10, "size")).toBe("struct conn { int fd; char _4[4]; char *buf; long size; char _18[8]; struct server *owner; }");
  }, 180_000);

  test("the rest of the text of the user stays, and no member moves", async () => {
    const field = await open("stays", "typedef struct {\n  int fd; /* the socket, or \u00f1 */\n  // 4 bytes that nobody uses\n  char *buf, tail[4];\n} conn_t;", "long twice(conn_t *c)");
    expect(await field("conn_t", 0x11, "end")).toContain("/* the socket, or \u00f1 */\n  // 4 bytes that nobody uses\n  char *buf, end[4];\n}");
    expect(await field("conn_t", 4, "int flags")).toContain("int flags; char *buf, end[4];");
    expect(await field("conn_t", 8, "long buf")).toContain("conn_t already has buf there");
    expect(await field("conn_t", 0x14, "long far")).toContain("it would not be at 0x14, because of its alignment");
    expect(await field("conn_t", 0x18, "nothing far")).toContain("unknown type name 'nothing'");
    expect(await field("other", 0, "int x")).toBe("no declaration has a struct other");
  }, 180_000);

  test("a member that does not fit in the unknown bytes is refused", async () => {
    const field = await open("fits", "struct conn { char _0[6]; short last; };");
    expect(await field("conn", 4, "int wide")).toBe("int wide has 4 bytes, and only 2 are free there");
    expect(await field("conn", 2, "short middle")).toBe("struct conn { char _0[2]; short middle; char _4[2]; short last; }");
  }, 180_000);
});
