import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { startEmulator } from "../../emulator/index.ts";

const FILES = join(import.meta.dir, "../../../tests/fixtures/emulation");
const NOTES = join(FILES, "notes.txt");
const folder = await mkdtemp(join(tmpdir(), "gander-files-"));
afterAll(() => rm(folder, { recursive: true }));

const channel = startEmulator();
const isBuilt = !("problem" in channel);
if (isBuilt) channel.close();
const emulatorTest = test.skipIf(!isBuilt);
/** The first one uses the libc of gander, and the other one has its glibc inside. They find files with other system calls. */
const eachProgram = emulatorTest.each(["files", "files-static"].map((name) => [name, join(FILES, name)] as const));

async function gander(...args: string[]) {
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "../main.ts"), ...args, "--json"], {
    cwd: folder, env: { ...process.env, XDG_CACHE_HOME: folder, XDG_DATA_HOME: folder }, stdout: "pipe", stderr: "pipe",
  });
  const [out, error] = await Promise.all([text(run.stdout), text(run.stderr)]);
  return out === "" ? { error } : JSON.parse(out).answer;
}

// The real program printed files.txt in a folder with notes.txt.
eachProgram("%s sees and changes its files as on a real system", async (_, program) => {
  const { stopped, output, files } = await gander("emulate", program, "report", "--file", `notes.txt=${NOTES}`);
  expect({ stopped, output }).toEqual({ stopped: "it returned", output: await Bun.file(join(FILES, "files.txt")).text() });
  expect(files).toEqual([{ path: "out.txt", size: 12 }]); // it removed the others
}, 180_000);

eachProgram("%s stops at a file that nobody gave, and the user can say that it is not there", async (_, program) => {
  const count = (...options: string[]) => gander("emulate", program, "count_lines", "text:notes.txt", ...options);
  const { stopped, note } = await count("--file", `other.txt=${NOTES}`);
  expect(stopped).toMatch(/ calls open(at)?\(.*"notes.txt", 0x\w+\) of the system$/);
  expect(note).toEqual([expect.stringMatching(/--file notes\.txt=<path>, .* --returns open(at)?=-2$/)]);
  expect(Number(await count("--returns", "open=-2").then(({ result }) => result)) | 0).toBe(-1);
  // The result is only for the files that nobody gave.
  expect(Number(await count("--returns", "open=-2", "--file", `/x/..//./notes.txt=${NOTES}`).then(({ result }) => result))).toBe(2);
  expect(Number(await gander("emulate", program, "size_of", "text:a", "--returns", "stat=-2").then(({ result }) => result)) | 0).toBe(-2);
}, 180_000);

emulatorTest("a file that the function appends to matters, unless it is not there", async () => {
  const add = (...options: string[]) => gander("emulate", join(FILES, "files"), "add_line", "text:log.txt", ...options);
  expect(await add()).toMatchObject({ stopped: 'fopen calls open("log.txt", 0x8441) of the system', files: [] });
  expect(await add("--returns", "open=-2")).toMatchObject({ stopped: "it returned", files: [{ path: "log.txt", size: 9 }] });
  await Bun.write(join(folder, "old.txt"), "old\n");
  const { files, note } = await add("--file", "log.txt=old.txt", "--get", "./log.txt=new.txt", "--get", "none.txt=none.txt");
  expect(files).toEqual([{ path: "log.txt", size: 13 }]);
  expect(note).toEqual(["new.txt has the 13 bytes of ./log.txt", "the program left no file none.txt, so gander did not write none.txt"]);
  expect(await Bun.file(join(folder, "new.txt")).text()).toBe("old\none more\n");
  expect(await Bun.file(join(folder, "old.txt")).text()).toBe("old\n");
});

emulatorTest("the pages after the end of a file cannot be used", async () => {
  expect(await gander("emulate", join(FILES, "files"), "after_map", "text:notes.txt", "--file", `notes.txt=${NOTES}`)).toMatchObject({ stopped: expect.stringMatching(/^it reads 0x\w+000 \(malloc\), and it cannot$/) });
});

emulatorTest("a wrong --file says what is wrong", async () => {
  const problemOf = async (value: string) => (await gander("emulate", join(FILES, "files"), "count_lines", "text:a", "--file", value)).error;
  expect(await problemOf("notes.txt")).toContain("notes.txt is not a name that the function opens and a file, such as notes.txt=./notes.txt");
  expect(await problemOf("a=none.txt")).toContain("there is no file none.txt");
});

emulatorTest("fuzz gives the input as a file, and its command shows the same with emulate", async () => {
  await Bun.write(join(folder, "good.img"), "IMG\x04abcd");
  const program = join(FILES, "files");
  const { places, unfinished, again } = await gander("fuzz", program, "load_image", "text:my photo.png", "--file", "my photo.png=input", "--file", `other=${NOTES}`, "--seed", "good.img", "--seconds", "2");
  expect(unfinished).toEqual([]);
  expect(places).toEqual([expect.objectContaining({ where: expect.stringMatching(/^load_image\+/), stopped: expect.stringMatching(/^fread writes .* right after the 16 bytes that malloc gave$/) })]);
  expect(again).toContain(`'my photo.png=${places[0].file}' --file other=`);
  const shown = Bun.spawn(["sh", "-c", `${again.replace(/^gander/, '"$@"')} --json`, "sh", process.execPath, join(import.meta.dir, "../main.ts")], { cwd: folder, env: { ...process.env, XDG_CACHE_HOME: folder, XDG_DATA_HOME: folder }, stdout: "pipe" });
  expect(JSON.parse(await text(shown.stdout)).answer).toMatchObject({ stopped: places[0].stopped, where: places[0].where });
}, 180_000);

eachProgram("%s keeps a result of the user apart from its files", async (_, program) => {
  const resultOf = async (...args: string[]) => {
    const { stopped, result } = await gander("emulate", program, ...args);
    return stopped === "it returned" ? Number(result) | 0 : stopped;
  };
  await Bun.write(join(folder, "a.txt"), "A");
  // Nobody knows what the descriptor of the user has.
  expect(await resultOf("first_of_two", "text:none", "text:a.txt", "--returns", "open=3", "--file", "a.txt=a.txt")).toMatch(/ calls read\(/);
  expect(await resultOf("first_of_two", "text:a.txt", "text:none", "--returns", "open64=-2", "--file", "a.txt=a.txt")).toBe("A".charCodeAt(0));
  expect(await resultOf("write_new", "text:new.txt", "--returns", "open=-13")).toBe(-13);
  for (const path of ["/dev/stdout", "folder/"]) expect(await resultOf("write_new", `text:${path}`)).toMatch(/ calls open(at)?\(/);
  for (const name of ["change_shared", "change_later"]) expect(await resultOf(name, "text:a.txt", "--file", "a.txt=a.txt")).toMatch(/ calls p?(mmap|write)/);
  expect(await resultOf("open_too_many", "text:a.txt", "--file", "a.txt=a.txt")).toBe(24_001); // EMFILE, and still one byte
  expect(await resultOf("own_creat", "--returns", "creat=5")).toBe(5);
}, 180_000);

emulatorTest("a read that goes over the end of an argument stops there, also at the end of a page", async () => {
  await Bun.write(join(folder, "large.bin"), "a".repeat(5000));
  const { stopped } = await gander("emulate", join(FILES, "files"), "read_page", "text:large.bin", "zeros:4096", "--file", "large.bin=large.bin");
  expect(stopped).toBe("read writes argument 2+0x1000, and argument 2 has 4096 bytes");
});

emulatorTest("a file that is not here is no bug, and there is only one input", async () => {
  const program = join(FILES, "files");
  const { places, unfinished } = await gander("fuzz", program, "count_lines", "text", "--seconds", "0.5");
  expect({ places, unfinished }).toEqual({ places: null, unfinished: [expect.objectContaining({ stopped: expect.stringMatching(/^fopen calls open\(/) })] });
  for (const args of [["text:a"], ["input", "--file", "a=input"], ["text:a", "--file", "a=input", "--file", "b=input"]]) {
    expect((await gander("fuzz", program, "count_lines", ...args)).error).toMatch(/one argument has to be input, or text.* Or one file, such as --file photo\.png=input/);
  }
}, 180_000);
