import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { startEmulator } from "../../emulator/index.ts";

/** Built from files.c, which uses the functions of the system, and from streams.c, which uses the ones of the C library. */
const [SYSTEM, LIBRARY] = ["files.dll", "streams.dll"].map((name) => join(import.meta.dir, "../../../tests/fixtures/pe", name)) as [string, string];
const folder = await mkdtemp(join(tmpdir(), "gander-windows-files-"));
afterAll(() => rm(folder, { recursive: true }));

const channel = startEmulator();
const isBuilt = !("problem" in channel);
if (isBuilt) channel.close();
const emulatorTest = test.skipIf(!isBuilt);

async function gander(...args: string[]) {
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "../main.ts"), ...args, "--json"], {
    cwd: folder, env: { ...process.env, XDG_CACHE_HOME: folder, XDG_DATA_HOME: folder }, stdout: "pipe", stderr: "pipe",
  });
  const [out, error] = await Promise.all([text(run.stdout), text(run.stderr)]);
  return out === "" ? { error } : JSON.parse(out).answer;
}
const wide = (path: string) => `bytes:${Buffer.from(`${path}\0`, "utf16le").toString("hex")}`;
/** Runs a function that opens `a.txt` with these bytes. */
async function emulate(program: string, name: string, path: string, bytes: string, ...options: string[]) {
  const file = `${Bun.hash(bytes)}.txt`;
  await Bun.write(join(folder, file), Buffer.from(bytes, "latin1"));
  return gander("emulate", program, name, path, "--file", `a.txt=${file}`, ...options);
}
const linesOf = ({ stopped, output }: { stopped: string; output?: string }) => stopped === "it returned" ? output!.trimEnd().split("\n") : [stopped];
const system = async (name: string, bytes: string, ...options: string[]) => linesOf(await emulate(SYSTEM, name, wide("C:\\A.TXT"), bytes, ...options));
const library = async (name: string, bytes: string, ...options: string[]) => linesOf(await emulate(LIBRARY, name, "text:a.txt", bytes, ...options));
const readBack = async (file: string) => Buffer.from(await Bun.file(join(folder, file)).bytes()).toString("latin1");
const CRLF = "one\r\ntwo\r\nthree\r\n";

// The numbers of the errors are the ones of the manual: 5 is ERROR_ACCESS_DENIED, 6 ERROR_INVALID_HANDLE, 38 ERROR_HANDLE_EOF, 131 ERROR_NEGATIVE_SEEK.
emulatorTest("a program for Windows opens, reads and measures a file with its system", async () => {
  expect(await system("read_all", "one two three")).toEqual([
    "type 1, size 13, terminal 2",
    "[one ] [two ] [thre] [e] then 0",
    "back to 10, 3 bytes: ree",
    "ReadFile(file, bytes, 2, &done, &place): 1, error 0", // with an OVERLAPPED at 1
    "ne, done 2, now at 3",
    "ReadFile(file, bytes, 2, &done, &place): 0, error 38",
    "SetFilePointerEx(file, -1, 0, 0): 0, error 131",
    "WriteFile(file, \"x\", 1, &done, 0): 0, error 5",
    "SetEndOfFile(file): 0, error 5",
    "CloseHandle(file): 1, error 0",
    "CloseHandle(file): 0, error 6",
    "ReadFile(file, bytes, 1, &done, 0): 0, error 6",
  ]);
}, 180_000);

emulatorTest("Windows finds a file with other letters, the other bar and its drive", async () => {
  await Bun.write(join(folder, "photo"), "photo");
  const attributesOf = async (path: string, name: string) => {
    const { stopped, result } = await gander("emulate", SYSTEM, "attributes", wide(path), "--file", `${name}=photo`);
    return stopped === "it returned" ? Number(result) : stopped;
  };
  const ARCHIVE = 0x20;
  for (const path of ["C:\\Data\\Foto.png", "c:/data/foto.PNG", "\\data\\.\\x\\..\\foto.png", "data\\foto.png", "\\\\?\\C:\\data\\foto.png"]) expect(await attributesOf(path, "data/foto.png")).toBe(ARCHIVE);
  for (const path of ["D:\\data\\foto.png", "\\\\server\\data\\foto.png"]) expect(await attributesOf(path, "data/foto.png")).toStartWith("GetFileAttributesW calls stat(");
  expect(await attributesOf("\\\\Server\\data\\foto.png", "//server/data/foto.png")).toBe(ARCHIVE);
  expect(await attributesOf("C:\\unc\\foto.png", "unc/foto.png")).toBe(ARCHIVE); // a normal folder
  // `..` stays in the drive, and in the folder of the other computer.
  expect(await attributesOf("D:\\..\\foto.png", "foto.png")).toStartWith("GetFileAttributesW calls stat(");
  for (const [path, name] of [["D:\\..\\foto.png", "d:/foto.png"], ["\\\\?\\UNC\\server\\data\\foto.png", "//server/data/x/../../foto.png"]] as const) expect(await attributesOf(path, name)).toBe(ARCHIVE);
  // They have a rule of their own.
  for (const path of ["CON", "x\\nul.txt", "\\\\.\\pipe\\log", "a.txt ", "a.txt:more"]) expect(await attributesOf(path, "a")).toBe("it calls the import GetFileAttributesW");
}, 180_000);

emulatorTest("a file that nobody gave stops the function, unless the user says that it is not there", async () => {
  const path = "C:\\data\\Foto.png";
  const { stopped, note } = await gander("emulate", SYSTEM, "read_all", wide(path));
  expect(stopped).toBe('CreateFileW calls open("C:\\\\data\\\\Foto.png", 0x0) of the system');
  expect(note).toEqual([expect.stringContaining(`Give it with --file '${path}'=<path>, or say that it is not there with --returns open=-2`)]);
  expect(await gander("emulate", SYSTEM, "read_all", wide(path), "--returns", "open=-2").then(linesOf)).toEqual(["no file, error 2"]); // ERROR_FILE_NOT_FOUND
  const ENOENT = 2;
  expect(Number(await gander("emulate", LIBRARY, "count_lines", "text:a.txt", "--returns", "open=-2").then(({ result }) => result)) | 0).toBe(-ENOENT);
}, 180_000);

emulatorTest("a program for Windows writes a file, and the user gets it", async () => {
  expect(await system("write_new", "old", "--get", "a.TXT=new.bin")).toEqual([
    "FlushFileBuffers(file): 1, error 0",
    "OPEN(path, WRITE, 0, NEW_ONLY) != NOTHING: 0, error 80", // ERROR_FILE_EXISTS
    "it was there: 183", // ERROR_ALREADY_EXISTS
    "size 13",
  ]);
  expect(await readBack("new.bin")).toBe("hello\0\0!end++");
}, 180_000);

emulatorTest("a file is only for the handles that share it, and a lock is for its handle", async () => {
  expect(await system("share", "one")).toEqual([
    "OPEN(path, READ, 1, OLD_ONLY) != NOTHING: 1, error 0",
    "OPEN(path, WRITE, 3, OLD_ONLY) != NOTHING: 0, error 32", // ERROR_SHARING_VIOLATION
    "OPEN(path, READ, 0, OLD_ONLY) != NOTHING: 0, error 32",
    "OPEN(path, 0, 0, OLD_ONLY) != NOTHING: 1, error 0",
    "OPEN(path, READ, 3, OLD_EMPTIED) != NOTHING: 0, error 87", // ERROR_INVALID_PARAMETER
    "DeleteFileW(path): 0, error 32",
    "LockFileEx(file, 3, 0, 1, 0, &place): 1, error 0",
    "copy reads n",
    "UnlockFileEx(copy, 0, 2, 0, &place): 0, error 158", // ERROR_NOT_LOCKED
    "UnlockFileEx(copy, 0, 1, 0, &place): 1, error 0",
  ]);
}, 180_000);

emulatorTest("a file can be memory, until something would change both", async () => {
  expect(await system("map", "one two three")).toEqual([
    "MapViewOfFile(mapping, 2, 0, 0, 0): 0, error 5",
    "MapViewOfFile(mapping, 4, 0, 1, 0): 0, error 1132", // ERROR_MAPPED_ALIGNMENT
    "one t, type 0x40000, access 2", // MEM_MAPPED and PAGE_READONLY
    "UnmapViewOfFile(view): 1, error 0",
    "UnmapViewOfFile(view): 0, error 487", // ERROR_INVALID_ADDRESS
    "a new one, error 0. access 4, first 4", // PAGE_READWRITE
    "it keeps z, and starts with 0",
    "CreateFileMappingW(NOTHING, 0, 4, 0, 0, 0): 0, error 87",
  ]);
  expect(await system("after_view", "one")).toEqual([expect.stringMatching(/^it reads 0x\w+ .*free already$/)]);
  expect(await system("write_view", "one")).toEqual(["it calls the import MapViewOfFile"]);
  expect(await system("write_under_view", "one")).toEqual(["it calls the import WriteFile"]);
  expect(await system("delete_under_view", "one")).toEqual(["it calls the import DeleteFileW"]);
  expect(await system("protect_view", "one")).toEqual(["it calls the import VirtualProtect"]);
  // With FILE_FLAG_OVERLAPPED too, until the program reads.
  expect(await emulate(SYSTEM, "open_for_later", wide("a.txt"), "one")).toMatchObject({ stopped: "it calls the import ReadFile", output: "size 3, starts with o\n" });
}, 180_000);

// A FILETIME counts from 1601 in parts of 100 ns: this one is 2026-01-01, when the clock of the emulator starts.
emulatorTest("the system describes a file", async () => {
  expect(await system("describe", "one two three")).toEqual([
    "attributes 0x20, written 0x1dc7ab192810000, size 13, names 1",
    "size 13",
    "GetFileInformationByHandleEx(file, 1, long_about, 23): 0, error 24", // ERROR_BAD_LENGTH
    "ReadFile(file, about, 1, &size, 0): 0, error 5",
    "attributes 0x20 and 0x20, size 13",
  ]);
}, 180_000);

emulatorTest("a file gets another name, and goes away", async () => {
  expect(await system("move", "one")).toEqual([expect.stringMatching(/^MoveFileExW calls stat\("C:.*other\.txt", /)]);
  expect(await system("move", "one", "--returns", "stat=-2")).toEqual([
    "MoveFileExW(path, other, 0): 1, error 0",
    "MoveFileExW(path, other, 0): 0, error 2",
    "MoveFileExW(other, path, 0): 0, error 183",
    "MoveFileExW(other, path, 1): 1, error 0",
    "DeleteFileW(path): 1, error 0",
    "DeleteFileW(path): 0, error 2",
  ]);
  expect(await system("delete_asked", "one")).toEqual(["it calls the import DeleteFileW"]);
  expect(await system("replace_open", "one", "--returns", "open=-2")).toEqual(["it calls the import MoveFileExW"]);
}, 180_000);

emulatorTest("the names of files are only text", async () => {
  expect(await gander("emulate", SYSTEM, "names").then(linesOf)).toEqual([
    "a.txt: 8, C:\\a.txt, a.txt",
    "..\\data//./Foto.png: 16, C:\\data\\Foto.png, Foto.png",
    "c:\\x\\..\\y\\: 5, c:\\y\\, (null)",
    "\\z: 4, C:\\z, z",
    "C:q: 4, C:\\q, q",
    "x\\y\\..: 4, C:\\x, x",
    "a\\.: 4, C:\\a, a",
    "..: 3, C:\\, (null)",
    "6 5 3", // without room for the zero, it says how much it needs
    "4 3 C:\\",
    "11 C:\\Windows\\", // where temporary files go without TMP, TEMP and USERPROFILE
  ]);
}, 180_000);

emulatorTest("a text has one letter for the end of a line, and two in the file", async () => {
  const path = wide("a.txt");
  const modes = async (bytes: string) => linesOf(await emulate(LIBRARY, "read_modes", path, bytes));
  expect(await modes(CRLF)).toEqual([
    "size 17. 14 bytes: one<10>two<10>three<10>", "at the end 1, error 0",
    "size 17. 17 bytes: one<13><10>two<13><10>three<13><10>", "at the end 1, error 0",
  ]);
  // Ctrl-Z is the end of a text, and a CR alone is a letter.
  expect(await modes("one\rtwo\r\r\n\x1arest")).toEqual([
    "size 15. 9 bytes: one<13>two<13><10>", "at the end 1, error 0",
    "size 15. 15 bytes: one<13>two<13><13><10><26>rest", "at the end 1, error 0",
  ]);
  expect(await library("write_modes", "", "--get", "a.txt=a.out")).toEqual([
    "ftell(file): 15, errno 0",
    "fgetc(file): -1, errno 9", // it is only for writing
    "ftell(file): 0, errno 0", // it adds to the end, but it starts at 0
    "ftell(file): 18, errno 0",
    "18 bytes: one 1<13><10>two<13><13><10><13><10>a<10>b",
  ]);
  await emulate(LIBRARY, "add_after_end", "text:a.txt", "in\x1a", "--get", "a.txt=a.out");
  expect(await readBack("a.out")).toBe("inmore");
}, 180_000);

emulatorTest("the position in a text is the one of the file, and it stops when nobody knows it", async () => {
  const tell = async (bytes: string, mode: string) => linesOf(await emulate(LIBRARY, "tell_lines", "text:a.txt", bytes, `text:${mode}`));
  expect(await tell(CRLF, "r")).toEqual(["5 10", "again two", "104 is not 116"]); // `h` and `t` of three
  expect(await tell("one\ntwo\nthree\n", "rb")).toEqual(["4 8", "again two", "104 is not 116"]);
  expect(await tell("one\ntwo\nthree\n", "r")).toEqual(["it calls the import _ftelli64"]);
}, 180_000);

// 2 is ENOENT, 9 EBADF, 13 EACCES, 17 EEXIST, and 22 EINVAL.
emulatorTest("the C library of Windows says what is wrong with a file", async () => {
  const notThere = ["open", "access", "stat", "unlink"].flatMap((name) => ["--returns", `${name}=-2`]);
  expect(await library("errors", "one", ...notThere)).toEqual([
    'fopen("none.txt", "r"): 0, errno 2',
    'fopen(path, "tr"): 0, errno 22',
    'fopen(path, "wx"): 0, errno 17',
    'fopen_s(&file, path, "r+"): 0, errno 0',
    '!!fopen(path, "r"): 0, errno 13',
    "fclose(file): 0, errno 0",
    "_open(path, 3): -1, errno 22",
    "_open(path, 1 | CREATING | ONLY_NEW, 0x180): -1, errno 17",
    "_sopen_s(&number, path, 0, 0x99, 0): 22, errno 22",
    "_read(77, &number, 1): -1, errno 9",
    '_write(number, "x", 1): -1, errno 9',
    "_lseek(number, -1, FROM_START): -1, errno 22",
    "remove(path): -1, errno 13",
    "_close(number): 0, errno 0",
    "_close(number): -1, errno 9",
    "_access(path, 4): 0, errno 0",
    '_access("none.txt", 0): -1, errno 2',
    'rename("none.txt", path): -1, errno 2',
    "rename(path, path + 1): 0, errno 0",
    "remove(path + 1): 0, errno 0",
    "remove(path + 1): -1, errno 2",
  ]);
}, 180_000);

emulatorTest("the numbers of the C library and the handles of the system are two things", async () => {
  expect(await library("descriptors", CRLF)).toEqual([
    "3 and 4, terminal 0 and 1",
    "3 bytes: one",
    "at 3, end 0, size 17",
    "it was 0x4000", // _O_TEXT
    "17 bytes: one<13><10>two<13><10>three<13><10>",
    "the handle is another number: 1",
    "1 bytes: <10>",
    "the first free one: 3",
  ]);
  expect(await library("change_size", "", "--get", "a.txt=size.out")).toEqual(["_chsize_s(number, 3): 0, errno 0", "_chsize_s(number, -1): 22, errno 22", "_tell(number): 6, errno 0", "_chsize_s(number, 5): 0, errno 0"]);
  expect(await readBack("size.out")).toBe("abc\0\0");
  expect(await library("redirect", "", "--get", "a.txt=print.out")).toEqual(["to the terminal"]);
  expect(await readBack("print.out")).toBe("to the file\r\n");
}, 180_000);

emulatorTest("a program computes the address of its output, and cannot look inside a FILE", async () => {
  await Bun.write(join(folder, "input"), "hello\r\n");
  expect(await gander("emulate", LIBRARY, "standard", "--stdin", "input").then(linesOf)).toEqual(["output 2", "input hello"]);
  expect(await library("other_ways", "one")).toEqual(["_open(path, 0): -1, errno 13", "at the end 1, then 0", "before 3, after 4", "_close(number): -1, errno 9"]);
  expect(await library("read_twice", "one")).toEqual(["2 bytes: on", "it only read these: 2"]);
  expect(await library("after_close", "one")).toEqual(["it calls the import fgetc"]);
  expect(await library("look_inside", "one")).toEqual([expect.stringMatching(/^it reads 0x\w+, and it cannot$/)]);
}, 180_000);

emulatorTest("an error of a file does not hide the rest, and the user sees all that goes to the terminal", async () => {
  expect(await library("go_on", "last")).toEqual([
    'fprintf(file, "one %d", 1): -1, errno 9',
    "fread(line, huge, huge, file): 0, errno 22",
    "fwrite(line, huge, huge, file): 0, errno 22",
    "the last line: last", // the errors of before are not of this read
    "added",
    "seen",
  ]);
  expect(await library("copy_all", "")).toEqual(["it calls the import _dup"]);
}, 180_000);

emulatorTest("each _stat has its own shape", async () => {
  await Bun.write(join(folder, "tool"), "one two three");
  const TIME = Date.UTC(2026, 0, 1) / 1000;
  expect(await gander("emulate", LIBRARY, "describe", "text:tool.exe", wide("tool.exe"), "--file", "tool.exe=tool", "--returns", "stat=-2").then(linesOf)).toEqual([
    `drive 2 and 2, mode 0x81ff, names 1, size 13, times ${TIME} ${TIME} ${TIME}`, // C is the third drive, and an .exe can run
    `size 13, times ${TIME} ${TIME} ${TIME}`,
    ...Array(4).fill(`mode 0x81b6, size 13, time ${TIME}`),
    "terminal 0x21b6, number 1",
    '_stat64("none.txt", about): -1, errno 2',
  ]);
}, 180_000);

emulatorTest("a library finds the date and turns the name of a file into other letters", async () => {
  const around = (name: string) => gander("emulate", LIBRARY, "around", wide(name)).then(linesOf);
  expect(await around("ab")).toEqual(["2026-1-1, day 4", "_gmtime64_s(parts, &never): 22, errno 22", "-1 0", "point ., size 3", "2 ab"]); // a Thursday, and EINVAL
  expect(await around("abcd").then((lines) => lines.at(-1))).toBe("3 abc----"); // without room for the zero
  expect(await around("\u00e9")).toEqual(["it calls the import wcstombs"]);
}, 180_000);

emulatorTest.each([["ReadFile", SYSTEM, wide("my photo.png")], ["fread", LIBRARY, "text:my photo.png"]])("fuzz finds a bug in what %s reads", async (reader, program, path) => {
  await Bun.write(join(folder, "good.img"), "IMG\x04abcd");
  const { places, again } = await gander("fuzz", program, "load_image", path, "--file", "My Photo.png=input", "--seed", "good.img", "--seconds", "2");
  expect(places).toEqual([expect.objectContaining({ where: expect.stringMatching(/^load_image\+/), stopped: expect.stringMatching(new RegExp(`^${reader} writes .* right after the 16 bytes that malloc gave$`)) })]);
  expect(again).toContain(`'My Photo.png=${places[0].file}'`);
}, 180_000);
