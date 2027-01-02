import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { startEmulator } from "../../emulator/index.ts";

const FILES = join(import.meta.dir, "../../../tests/fixtures/emulation");
const cache = await mkdtemp(join(tmpdir(), "gander-emulate-"));
afterAll(() => rm(cache, { recursive: true }));

const channel = startEmulator();
const isBuilt = !("problem" in channel);
if (isBuilt) channel.close();

async function emulate(...args: string[]) {
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "../main.ts"), "emulate", ...args, "--json"], {
    cwd: FILES, env: { ...process.env, XDG_CACHE_HOME: cache, XDG_DATA_HOME: cache }, stdout: "pipe", stderr: "pipe",
  });
  const [out, error] = await Promise.all([text(run.stdout), text(run.stderr)]);
  return out === "" ? { error } : JSON.parse(out).answer;
}

// The libraries use a variable of the program, each other's variables of the thread, a constructor that needs another one, a table with an
// offset, a function that the program has too, and one that the system chooses. The program has a copy of a variable.
test.skipIf(!isBuilt)("a program with its libraries does the same as on a real system", async () => {
  const { stopped, output, changes, constructors, file } = await emulate("app", "report");
  expect({ stopped, output, constructors, file }).toEqual({ stopped: "it returned", output: await Bun.file(join(FILES, "app.txt")).text(), constructors: [], file: null });
  expect(changes).toEqual([
    { what: "shape_count", value: "0x4" }, { what: "turns", value: "0xc" }, { what: "libshapes.so:areas", value: "0x8" }, { what: "libbase.so.1:base_errors", value: "0x8" },
  ]);
});

test.skipIf(!isBuilt)("the function can be in a library, and the answer has the names of that library", async () => {
  // The program imports the first, only a library uses the second, and the third says its library.
  expect(await emulate("app", "copy_name", "text:hello")).toMatchObject({ file: "libshapes.so", stopped: "strcpy writes 0x7f8000000025 (malloc), right after the 5 bytes that malloc gave", where: "copy_name+0x1c" });
  expect(await emulate("app", "base_scale", "2", "2")).toMatchObject({ file: "libbase.so.1", stopped: "it returned", result: "200" });
  expect(await emulate("app", "libshapes.so:current_area", "1")).toMatchObject({ file: "libshapes.so", result: "420" });
  expect(await emulate("app", "libbase.so.1:base_area")).toMatchObject({ error: expect.stringContaining("there is no function base_area in libbase.so.1") });
  expect(await emulate("app", "libother.so:base_area")).toMatchObject({ error: expect.stringContaining("the program has no library libother.so. It has libshapes.so, libbase.so.1") });
});

test.skipIf(!isBuilt)("--returns is also for a function that one library calls in another", async () => {
  expect(await emulate("app", "current_area", "1", "--returns", "base_scale=5")).toMatchObject({ stopped: "it returned", result: "5" });
});

test.skipIf(!isBuilt)("a library alone says that its program can have what it needs", async () => {
  const { stopped, note } = await emulate("libshapes.so", "current_area", "1");
  expect(stopped).toBe("it uses the import current_shape");
  expect(note).toEqual(["current_shape can be in the program that uses this library, and then run the function from there: gander emulate <program> current_area"]);
});

test.skipIf(!isBuilt)("a library without a file has its name in the note", async () => {
  const alone = join(cache, "libshapes.so");
  await Bun.write(alone, Bun.file(join(FILES, "libshapes.so")));
  const { stopped, note } = await emulate(alone, "twice", "4");
  expect(stopped).toBe("it calls the import base_double");
  expect(note).toEqual([expect.stringContaining("Or in libbase.so.1, and then give the folder with --libraries")]);
  expect(await emulate(alone, "twice", "4", "--libraries", "libbase.so.1")).toMatchObject({ stopped: "it returned", result: "8", note: [] });
});

test.skipIf(!isBuilt)("a function that the program looked for in a library of the system is in no other library", async () => {
  const file = join(import.meta.dir, "../../../tests/fixtures/pe/system.dll");
  expect(await emulate(file, "use_new_function")).toMatchObject({ stopped: "it calls the import SetNewThing", note: [] });
});

// In "throws-static" the libc of the program is inside too, and nothing starts it. "throws-llvm" has the libc++ and the libunwind of LLVM.
test.skipIf(!isBuilt).each(["throws", "throws-static", "throws-llvm"])("%s catches its exceptions as on a real system", async (program) => {
  expect(await emulate(program, "read_header", "text:x")).toMatchObject({ stopped: "it returned", output: "bad header x\n", result: "0xffffffff" });
  expect(await emulate(program, "caught_outside", "9")).toMatchObject({ stopped: "it returned", result: "0x12" });
});

test.skipIf(!isBuilt)("an exception that goes out of the function has its type, its message and the place that throws it", async () => {
  expect(await emulate("throws", "not_caught", "text:x")).toMatchObject({ stopped: 'it throws BadHeader "bad header x", and does not catch it', where: expect.stringMatching(/^parse\+0x/) });
  expect(await emulate("throws", "throw_number", "5")).toMatchObject({ stopped: "it throws int, and does not catch it", where: expect.stringMatching(/^throw_number\+0x/) });
});

test.skipIf(!isBuilt)("a program can ask which files are in the memory", async () => {
  expect(await emulate("throws", "count_files")).toMatchObject({ stopped: "it returned", result: "0x1" });
});

// A program of glibc has its structs and expects its results. A static one also needs what its own start prepares.
test.skipIf(!isBuilt).each(["libc", "libc-static"])("%s gets from its libc the same as on a real system", async (program) => {
  expect(await emulate(program, "report")).toMatchObject({ stopped: "it returned", output: await Bun.file(join(FILES, "libc.txt")).text(), result: "0x8" });
});

test.skipIf(!isBuilt)("a large program gets what it asks for when it starts", async () => {
  expect(await emulate("large", "main")).toMatchObject({ stopped: "it returned", output: await Bun.file(join(FILES, "large.txt")).text() });
  const answers = [await emulate("large", "forget_file"), await emulate("large", "cover_block")];
  expect(answers.map(({ stopped }) => stopped)).toEqual([expect.stringContaining("calls madvise("), expect.stringContaining("calls mmap(")]);
});

// tools/same-libc compares many more functions, but it needs Docker.
test.skipIf(!isBuilt)("letters, errors and dates are the ones of glibc", async () => {
  const answers = [await emulate("same", "letters"), await emulate("same", "texts")];
  expect(answers.map(({ stopped }) => stopped)).toEqual(["it returned", "it returned"]);
  expect(answers.map(({ output }) => output).join("")).toBe(await Bun.file(join(FILES, "same.txt")).text());
  expect(answers.map(({ note }) => note)).toEqual([[], []]);
});

test.skipIf(!isBuilt)("a note says where glibc can give another result", async () => {
  expect(await emulate("same", "twice")).toMatchObject({ stopped: "it returned", note: [expect.stringMatching(/^mktime: glibc can choose the other hour/)] });
});

test.skipIf(!isBuilt)("a language that is not here gives an error, and a thread stops the function", async () => {
  expect(await emulate("libc", "languages")).toMatchObject({ stopped: "it returned", result: "0x1" });
  expect(await emulate("libc", "threads")).toMatchObject({ stopped: "it calls the import pthread_create" });
  expect(await emulate("libc-static", "threads")).toMatchObject({ stopped: expect.stringMatching(/^it calls clone3\(/) });
});

// Two files have the same variables, a function chooses with the help of another library, and a library has the name of one of glibc.
test.skipIf(!isBuilt)("names go to the first file that has them, as on a real system", async () => {
  const functions = ["set_depth", "add_forty", "get_limit", "trim"];
  const answers = await Promise.all(functions.map((name) => emulate("shares", name)));
  expect(answers.map(({ stopped }) => stopped)).toEqual(functions.map(() => "it returned"));
  expect(`${answers.map(({ result }) => Number(result)).join(" ")}\n`).toBe(await Bun.file(join(FILES, "shares.txt")).text());
});

test.skipIf(!isBuilt)("--set changes the variable that the code uses, which can be in another file", async () => {
  expect(await emulate("app", "count_shape", "--set", "shape_count=10")).toMatchObject({ result: "11" }); // the program has a copy
  expect(await emulate("shares", "lib_limit", "--set", "limit=bytes:09000000")).toMatchObject({ result: "0x9" });
});

test.skipIf(!isBuilt)("--returns is also for a function that another one chooses", async () => {
  expect(await emulate("app", "twice", "21", "--returns", "base_double=5")).toMatchObject({ stopped: "it returned", result: "5" });
});

test.skipIf(!isBuilt)("what is not here has its name: a thread variable, and a function that a missing library helps to choose", async () => {
  const alone = join(cache, "alone");
  await Bun.write(join(alone, "libshapes.so"), Bun.file(join(FILES, "libshapes.so")));
  await Bun.write(join(alone, "librules.so"), Bun.file(join(FILES, "librules.so")));
  await Bun.write(join(alone, "shares"), Bun.file(join(FILES, "shares")));
  expect(await emulate(join(alone, "libshapes.so"), "errors_of_base")).toMatchObject({ stopped: "it uses the import base_errors", note: [expect.stringContaining("libbase.so.1")] });
  expect(await emulate(join(alone, "shares"), "add_forty")).toMatchObject({ stopped: "it calls the import add" });
});

test.skipIf(!isBuilt)("a program finds the library that it asks for by its path", async () => {
  expect(await emulate("paths", "get_value")).toMatchObject({ stopped: "it returned", result: "0x8" });
});

test.skipIf(!isBuilt)("a variable of a library is not a function", async () => {
  expect(await emulate("libshapes.so", "base_ready")).toMatchObject({ error: expect.stringContaining("base_ready") });
});

// The program and a library define the same function, one library has old versions, and the other only the older table of names.
test.skipIf(!isBuilt)("a program finds names, files and addresses while it runs, as on a real system", async () => {
  expect(await emulate("finds", "main")).toMatchObject({ stopped: "it returned", output: await Bun.file(join(FILES, "finds.txt")).text() });
});

test.skipIf(!isBuilt)("a note says which names a real system could have, and --returns gives them", async () => {
  expect(await emulate("finds", "two_of_nobody")).toMatchObject({ result: "0x3", note: ["dlsym gives 0 for names that a real system could have: pthread_of_nobody, level_of_nobody"] });
  expect(await emulate("finds", "two_of_nobody", "--returns", "pthread_of_nobody=7")).toMatchObject({ result: "0x1", note: [expect.stringMatching(/: level_of_nobody$/)] });
});

test.skipIf(!isBuilt)("a library that is not in the memory stops dlopen, and so does the call of a function that gander cannot do", async () => {
  expect(await emulate("finds", "open_plugin")).toMatchObject({ stopped: "it calls the import dlopen", where: expect.stringMatching(/^open_plugin\+0x/), note: [expect.stringContaining("./plugins/libnobody.so is not in the memory")] });
  expect(await emulate("finds", "open_plugin", "--returns", "dlopen=0")).toMatchObject({ stopped: "it returned", result: "0x2", note: [] });
  expect(await emulate("finds", "open_other_folder")).toMatchObject({ result: "0x0", note: [expect.stringContaining("./plugins/libfirst.so is the library with that name")] });
  expect(await emulate("finds", "start_thread")).toMatchObject({ stopped: "it calls the import pthread_create" });
});
