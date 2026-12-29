import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { hasImage } from "../debugger/qemu/startQemu.ts";
import { forTerminal, toList, toText } from "./output.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-app-"));
afterAll(() => rm(folder, { recursive: true }));
const NETWORK = join(import.meta.dir, "../../tests/fixtures/elf/network.so");
const RECORDS = join(import.meta.dir, "../../tests/fixtures/elf/records");
const CRASH = join(import.meta.dir, "../../tests/fixtures/elf/crash");

async function gander(...args: string[]) {
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "main.ts"), ...args], {
    env: { ...process.env, XDG_CACHE_HOME: folder, XDG_DATA_HOME: folder }, stdout: "pipe", stderr: "pipe",
  });
  const [out, error, code] = await Promise.all([text(run.stdout), text(run.stderr), run.exited]);
  return { out, error, code };
}

test("a command that needs a function says which names are near", async () => {
  const names = join(import.meta.dir, "../../tests/fixtures/elf/names.so");
  const errors = await Promise.all([gander("function", names, "area"), gander("emulate", names, "area", "1"), gander("code", names, "area")]);
  for (const { error, code } of errors) expect([code, error]).toEqual([1, expect.stringContaining("Names with these letters: Square::area")]);
});

test("one command has what is needed to understand a function", async () => {
  await gander("comment", NETWORK, "0x187c", "no socket", "--agent", "--reason", "a test");
  const { out } = await gander("function", NETWORK, "dial", "--json");
  const [dial] = [JSON.parse(out).answer];
  expect(dial).toMatchObject({
    signature: "int dial(const char *host, const char *port)", source: "/src/network.c:13",
    usedBy: [{ how: "call", where: "main+0x10", address: "0x19d0", entry: null }, { how: "pointer", where: ".got.plt+0x18", address: "0x2c00", entry: null }], strings: [],
  });
  expect(dial.calls).toContainEqual({ kind: "import", address: null, name: "socket", signature: "int socket(int domain, int type, int protocol)", table: null, atFirst: false });
  expect(dial.code).toContainEqual({ address: "0x1869", instruction: "mov edi, dword ptr [r14 + 4]", note: "addrinfo->ai_family; domain" });
  expect((await gander("function", NETWORK, "dial")).out).toContain(`\n  0x187c  test eax, eax                               ; comment: "no socket"\n`);
});

test("a function that never returns says so, and so does each call to one", async () => {
  const [tell] = [JSON.parse((await gander("function", CRASH, "tell", "--json")).out).answer];
  expect(tell.returns).toBe("never");
  expect(tell.code.filter(({ note }: { note: string | null }) => note?.includes("never returns"))).toEqual([tell.code.at(-1)]);
  expect(JSON.parse((await gander("function", CRASH, "put", "--json")).out).answer.returns).toBeNull();
});

test("a correction says what it changed, and the next commands use it until it goes away", async () => {
  const command = async (...args: string[]) => JSON.parse((await gander(args[0]!, CRASH, ...args.slice(1), "--json")).out).answer;
  const lines = async () => (await command("function", "main")).code.length;
  const before = await lines();
  const said = await command("returns", "put", "never", "--reason", "a test");
  expect(said).toMatchObject({ where: "put", value: "never", new: [], gone: [] });
  expect(said.changed.map(({ name }: { name: string }) => name)).toContain("put");
  expect((await command("function", "put")).returns).toBe("never");
  expect(await command("corrections")).toEqual([{ address: said.address, where: "put", kind: "returns", value: "never", by: "user", reason: "a test" }]);
  expect((await gander("returns", CRASH, "put", "always", "--agent")).code).not.toBe(0);
  await command("undo");
  expect([await lines(), await command("corrections")]).toEqual([before, []]);
});

test("data without a name is there too", async () => {
  const [main] = [JSON.parse((await gander("function", RECORDS, "0x1001850", "--json")).out).answer];
  expect(main.data).toEqual([{ address: "0x1003db0", name: null, type: null }]);
  expect(main.code).toContainEqual({ address: "0x100188e", instruction: "lea rdi, [rip + 0x251b]", note: "0x1003db0; ptr" });
});

test("a text leads to the code that uses it", async () => {
  const { answer: strings } = JSON.parse((await gander("strings", RECORDS, "ITEMS", "--json")).out);
  expect(strings).toEqual([{ address: "0x100068c", text: "%s: %d items\n", usedBy: [{ how: "address", where: expect.stringMatching(/^main\+0x/), address: expect.any(String), entry: null }] }]);
});

test("an answer with nothing says where else to look, and a long text is only whole in JSON", async () => {
  expect((await gander("strings", RECORDS, "KRT2")).out).toContain("(nothing. A text that the program makes");
  expect(toText([{ text: "a".repeat(400), none: null }])).toBe(`text\n${"a".repeat(300)}... (400 letters. --json has all)`);
  expect(toList({ usedBy: Array.from({ length: 42 }, (_, i) => `call ${i}`) }, ["usedBy"])).toEndWith("  call 39\n  (2 more. --json has all)");
});

test("code goes on to the end of the function, and an address inside of an instruction says it", async () => {
  const code = async (...args: string[]) => JSON.parse((await gander("code", NETWORK, ...args, "--json")).out);
  const [whole, end, inside] = await Promise.all([code("dial", "--limit", "999"), code("dial", "--skip", "49"), code("dial+0x2", "--limit", "2")]);
  expect(whole).toMatchObject({ more: 0, answer: { length: 51, 5: { address: "0x181b", stack: "0x58", bytes: "48c745e800000000", instruction: "mov qword ptr [rbp - 0x18], 0", note: "list", source: "/src/network.c:14" } } });
  expect(end.answer).toEqual(whole.answer.slice(49));
  expect(inside).toMatchObject({ more: null, answer: [{ address: "0x1812", note: "inside of the instruction at 0x1811" }, { address: "0x1814", note: null }] });
});

test("functions counts the rows that uses gives", async () => {
  const [{ answer: functions }, { answer: uses }] = await Promise.all([gander("functions", NETWORK, "--json"), gander("uses", NETWORK, "dial", "--json")].map(async (run) => JSON.parse((await run).out)));
  expect(functions.find(({ name }: { name: string }) => name === "dial").uses).toBe(uses.length);
});

test("a function in a table of records has the name of its record", async () => {
  const entries = join(NETWORK, "../entries.so");
  const [uses, strings] = await Promise.all([gander("uses", entries, "echo", "--json"), gander("strings", entries, "echo")]);
  expect(JSON.parse(uses.out).answer).toMatchObject([{ how: "pointer", entry: { name: "echo", function: "0x2420" } }]);
  expect(strings.out).toContain("(name of echo)");
});

test("the memory of a core dump has strings, bytes and pointers", async () => {
  const core = join(folder, "values.core");
  await writeFile(core, Bun.gunzipSync(await Bun.file(join(NETWORK, "../../core/values.core.gz")).bytes()));
  const [strings, bytes, missing] = await Promise.all([gander("strings", core, "from malloc", "--json"), gander("bytes", core, "/tmp/fv/values", "4", "--json"), gander("bytes", core, "/tmp/fv/values+0x1000", "4")]);
  // One is a constant of the program, and the other one is its copy in the heap, that a struct in the heap points to.
  expect(JSON.parse(strings.out).answer).toMatchObject([{ usedBy: [] }, { usedBy: [{ how: "pointer", where: expect.stringMatching(/^0x/) }] }]);
  expect(JSON.parse(bytes.out).answer).toMatchObject([{ bytes: "7f454c46", section: "/tmp/fv/values" }]);
  expect(missing.error).toContain("the core dump does not have /tmp/fv/values+0x1000. Linux leaves out what is the same in a file");
});

test("a core dump says which block of the heap is broken, and what is next to it", async () => {
  const core = join(folder, "heap.core");
  await writeFile(core, Bun.gunzipSync(await Bun.file(join(NETWORK, "../../core/heap-broken.core.gz")).bytes()));
  const [heap] = JSON.parse((await gander("heap", core, "--json")).out).answer;
  const [at] = heap.broken.split(":");
  const near = JSON.parse((await gander("heap", core, `${at}+4`, "--json")).out).answer;
  expect(near.map(({ state }: { state: string }) => state)).toEqual(["cached", "used", "broken", "free"]);
  expect(near[1].text).toBe("A".repeat(24));
  expect((await gander("heap", CRASH)).error).toContain("only a core dump has a heap");
});

test("what the user wrote goes away only with --remove", async () => {
  expect((await gander("comment", CRASH, "main")).error).toContain("write the text, or --remove");
  expect((await gander("comment", CRASH, "main", "a text")).code).toBe(0);
  expect((await gander("comment", CRASH, "main", "b", "--remove")).code).toBe(1);
  expect((await gander("mark", CRASH, "main")).error).toContain("write the mark, or --remove");
  expect((await gander("comment", CRASH, "main", "--remove")).code).toBe(0);
  expect((await gander("comments", CRASH)).out).toBe("(nothing)\n");
});

test("changes shows the lines that are not the same, and says when it does not know the other function", async () => {
  const [old, next] = ["old", "new"].map((version) => join(import.meta.dir, `../../tests/fixtures/elf/rebuilt-${version}.so`)) as [string, string];
  const diff = (await gander("changes", old, next, "0x1190")).out;
  expect(diff).toContain("  + 0x11fb  cmp esi, 0x400\n  + 0x1201  jg 0x1258                                   ; if u16(eax) > 0x400 signed\n");
  expect(diff).toContain("    (3 equal)\n");
  expect((await gander("changes", old, next, "0x1290")).error).toContain("does not know which function");
  expect((await gander("changes", old, next, "0x12c0", "0x1310")).out).toContain('"closed the new one %d\\n"');
  expect((await gander("changes", old, old)).out).toBe("(nothing. The functions, the data and the strings are the same)\n");
  expect((await gander("changes", old, "nothing.so")).error).toContain("there is no file nothing.so");
});

test("a place of an answer works as an address", async () => {
  const [at, place, section] = await Promise.all(["0x187c", "dial+108", ".text+0x6c"].map(async (where) => (await gander("bytes", NETWORK, where, "4")).out));
  expect(place).toMatch(/^0x187c +\w{8} /m); // these bytes, and not the row of 16 that has them
  expect(place).toBe(at!);
  expect(section).toBe(at!);
  expect((await gander("code", NETWORK, "dial+110-2")).out).toBe((await gander("code", NETWORK, "0x187c")).out);
  expect((await gander("bytes", NETWORK, ".got.plt", "8")).out).toBe((await gander("bytes", NETWORK, ".got.plt+0", "8")).out);
  expect(JSON.parse((await gander("function", NETWORK, "dial+0x6c", "--json")).out).answer.name).toBe("dial");
  expect((await gander("bytes", NETWORK, ".interp")).out).toBe((await gander("bytes", NETWORK, ".interp", "28")).out); // the whole section
  expect((await gander("bytes", NETWORK, "nothing+4")).error).toContain("there is nothing at nothing+4");
});

test("rows with nothing but zeros are one", async () => {
  const server = join(import.meta.dir, "../../tests/fixtures/debugger/network"); // it has an array of 70000 bytes
  const { out } = await gander("bytes", server, ".bss");
  const { answer } = JSON.parse((await gander("bytes", server, ".bss", "--json")).out);
  const zeros = answer.find(({ bytes }: { bytes: string }) => bytes.length > 32).bytes;
  expect(out).toContain(`(${zeros.length / 2} zeros)`);
  expect(zeros).toMatch(/^0{130000,}$/);
});

test("a limit says how many rows are left", async () => {
  const all = JSON.parse((await gander("functions", NETWORK, "--json")).out);
  expect(all.more).toBe(0);
  const { out } = await gander("functions", NETWORK, "--limit", "3", "--skip", "2", "--json");
  expect(JSON.parse(out)).toMatchObject({ answer: all.answer.slice(2, 5), more: all.answer.length - 5 });
  expect((await gander("imports", NETWORK, "--limit", "4")).error).toBe("(6 more. --skip 4 shows them)\n");
  expect((await gander("imports", NETWORK, "--limit", "2.5")).error).toContain("--limit needs a whole number over 0");
});

test("the code of a function comes in parts, and the rest of the answer only with the first one", async () => {
  const read = async (...args: string[]) => JSON.parse((await gander("function", NETWORK, "dial", "--json", ...args)).out);
  const [all, first, next] = await Promise.all([read(), read("--limit", "5"), read("--skip", "5", "--limit", "3")]);
  expect(first.more).toBe(all.answer.code.length - 5);
  expect(first.answer).toEqual({ ...all.answer, code: all.answer.code.slice(0, 5) });
  expect(next.answer).toEqual({ address: "0x1810", name: "dial", code: all.answer.code.slice(5, 8) });
});

test("what a command does not use is an error, and says what to do", async () => {
  const problem = async (...args: string[]) => (await gander(...args)).error;
  expect(await Promise.all([
    problem("functions", NETWORK, "--at", "main"), problem("function", NETWORK, "dial", "5"), problem("function", NETWORK), problem(NETWORK, "function", "dial"),
    problem("function", "dial", NETWORK), problem("crash", NETWORK, "nothing.txt"), problem("functions", folder), problem("strngs", NETWORK),
  ])).toEqual([
    expect.stringContaining("functions has no option --at. It is for run."), expect.stringContaining("5 is too much for function: gander function <file> <function>"),
    expect.stringContaining("function needs more: gander function <file> <function>"), `the command goes first: gander function ${NETWORK} dial\n`,
    `there is no file dial. The file goes first: gander function ${NETWORK} dial\n`, "there is no file nothing.txt\n", expect.stringContaining("it is a folder"),
    "there is no command or file strngs. Did you mean strings?\n",
  ]);
});

test("the skill leads to the guide and does not touch the skills of others", async () => {
  const skills = join(folder, "skills");
  const file = join(skills, "gander/SKILL.md");
  expect((await gander("skill", "setup", skills)).code).toBe(0);
  expect(await readFile(file, "utf8")).toContain("follow the guide it prints");
  expect((await gander("skill", "remove", skills)).code).toBe(0);
  expect(existsSync(skills)).toBe(true);
  expect(existsSync(join(skills, "gander"))).toBe(false);

  await mkdir(join(skills, "gander"));
  await writeFile(file, "mine");
  for (const action of ["setup", "remove"]) expect((await gander("skill", action, skills)).code).toBe(1);
  expect(await readFile(file, "utf8")).toBe("mine");
});

test("marks say what is left to read", async () => {
  await gander("mark", RECORDS, "0x1001a7b", "suspicious", "--reason", "the count can be 8");
  await gander("mark", RECORDS, "0x1001a20", "reviewed", "--agent", "--reason", "less than 32");
  expect(JSON.parse((await gander("marks", RECORDS, "--json")).out).answer).toEqual([
    { address: "0x1001a20", name: "sub_1001a20", mark: "reviewed", by: "agent", why: "less than 32" },
    { address: "0x1001a60", name: "sub_1001a60", mark: "suspicious", by: "user", why: "the count can be 8" },
  ]);
  expect(JSON.parse((await gander("marks", RECORDS, "unmarked", "--json")).out).answer).toHaveLength(5);
  expect((await gander("mark", RECORDS, "0x1001a20", "good")).error).toContain("good is not a mark");
});

test("two recordings show only what is not the same", async () => {
  const bytes = await Bun.file(CRASH).bytes();
  const functions: { address: string; name: string }[] = JSON.parse((await gander("functions", CRASH, "--json")).out).answer;
  const offsetOf = (wanted: string) => Number(BigInt(functions.find(({ name }) => name === wanted)!.address) - code.address) + code.offset;
  const [mapping] = JSON.parse((await gander("mappings", CRASH, "--json")).out).answer.filter(({ permissions }: { permissions: string }) => permissions.includes("x"));
  const code = { address: BigInt(mapping.address), offset: Number(mapping.fileOffset) };
  const write = async (name: string, blocks: number[][]) => {
    const head = new Bun.CryptoHasher("sha256").update(bytes.subarray(0, 4096)).digest("hex");
    await writeFile(join(folder, name), JSON.stringify({ gander: "recording", version: 2, calls: [], lostCalls: 0, files: [{ path: "/a", size: bytes.length, head, blocks }] }));
    return join(folder, name);
  };
  const good = await write("good.run", [[offsetOf("main"), 1, 1], [offsetOf("put"), 1, 7], [offsetOf("tell"), 1, 1]]);
  const bad = await write("bad.run", [[offsetOf("main"), 1, 1], [offsetOf("put"), 1, 2]]);
  expect(JSON.parse((await gander("ran", CRASH, good, bad, "--json")).out).answer).toMatchObject([
    { difference: `function only in ${good}`, where: "tell", first: 1, second: 0 },
    { difference: "other number of times", where: "put", first: 7, second: 2 },
  ]);
  expect((await gander("ran", NETWORK, good)).error).toContain("has no code of this file. It has a");
});

test("the letters that control a terminal are not printed", () => {
  expect(forTerminal("a\x1b[2J\tb\n\x9bc")).toBe("a\\x1b[2J\tb\n\\x9bc");
  expect(toText([{ name: "\x02", to: "main" }])).toBe("name  to\n\\x02  main"); // as wide as it is on the screen
});

const FIXTURES = join(import.meta.dir, "../../tests/fixtures");
const rowsOf = async (...args: string[]) => (JSON.parse((await gander(...args, "--json")).out) as { answer: { name: string }[] }).answer;

test("a text chooses classes by their name, with the ones that come from them", async () => {
  const classes = join(FIXTURES, "elf/classes.so");
  // Label comes from Square, which comes from Shape.
  expect((await rowsOf("classes", classes, "shape")).map(({ name }) => name)).toEqual(["Shape", "Square", "Label"]);
  expect((await rowsOf("classes", classes, "runtime_error")).map(({ name }) => name)).toEqual(["Problem"]);
});

test("search gives names with loose letters only when no name has the text", async () => {
  const classes = join(FIXTURES, "elf/classes.so");
  const names = (await rowsOf("search", classes, "label")).map(({ name }) => name);
  expect(names.length).toBeGreaterThan(0);
  expect(names.filter((name) => !/label/i.test(name))).toEqual([]);
  expect((await rowsOf("search", classes, "sqvirt")).map(({ name }) => name)).toContain("Square::virtual_0");
});

test("an import has no code here, and a text that starts with - needs --", async () => {
  expect((await gander("function", join(FIXTURES, "debugger/returns"), "__libc_start_main")).error).toContain("__libc_start_main is an import of libc.so.6, so its code is in another file");
  expect((await gander("strings", NETWORK, "-gen")).error).toContain("A text that starts with - goes after --");
});

test.skipIf(!(await hasImage()))("a place in a library is after its name, and a place of an import is in its library", async () => {
  const returns = join(FIXTURES, "debugger/returns");
  const stopAt = async (at: string) => (await gander("run", returns, "--at", at, "--stops", "1"));
  const placeOf = ({ out }: { out: string }) => /^ {2}__libc_start_main\S* +(0x[0-9a-f]+)$/m.exec(out)?.[1];
  const [start, later] = await Promise.all([stopAt("libc:__libc_start_main"), stopAt("__libc_start_main+0x4")]);
  expect(BigInt(placeOf(later)!)).toBe(BigInt(placeOf(start)!) + 4n);
  const [number, outside] = await Promise.all([stopAt(`libc:${placeOf(later)}`), stopAt("libc:0xfffffff0")]);
  expect(placeOf(number)).toBe(placeOf(later));
  expect(outside.error).toContain("libc.so.6 has nothing at 0xfffffff0");
}, 180_000);

test("two functions with the same name in the source have the one of the file too", async () => {
  const methods = join(FIXTURES, "elf/methods.so");
  expect((await gander("function", methods, "gfx::Shape::title")).error).toContain("gfx::Shape::title can be 0x2470 _ZN3gfx5Shape5titleERKS0_, 0x2640 _ZNK3gfx5Shape5titleEv");
  expect((await gander("function", methods, "_ZNK3gfx5Shape5titleEv")).out).toContain("0x2640");
});

test("a text chooses symbols and imports", async () => {
  const methods = join(FIXTURES, "elf/methods.so");
  expect(new Set((await rowsOf("symbols", methods, "gfx::shape::TITLE")).map(({ name }) => name))).toEqual(new Set(["_ZN3gfx5Shape5titleERKS0_", "_ZNK3gfx5Shape5titleEv"])); // in two tables
  expect((await rowsOf("imports", join(FIXTURES, "debugger/heap"), "strcasecmp")).map(({ name }) => name)).toEqual(["strcasecmp"]);
});

test("a struct has its members with their places, and an alias with the same name is left out", async () => {
  const { out } = await gander("type", join(import.meta.dir, "../../tests/fixtures/pe/emulate.dll"), "PROCESS_INFORMATION", "--json");
  expect(JSON.parse(out).answer.map(({ definition, offset, name }: Record<string, string>) => [definition, offset, name])).toEqual([
    [undefined, "0x0", "hProcess"], [undefined, "0x8", "hThread"], [undefined, "0x10", "dwProcessId"], [undefined, "0x14", "dwThreadId"],
  ]);
});
