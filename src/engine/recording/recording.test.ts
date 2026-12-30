import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { FORKS, PIECES, SERVICE, STARTER } from "../../debugger/testServer.ts";
import type { Recorded, RecordedFile } from "../../debugger/index.ts";
import { LibraryStore } from "../debugging/libraryStore.ts";
import { qemuProgram } from "../debugging/qemuServer.ts";
import { runProgram } from "../debugging/runProgram.ts";
import { StopPoints } from "../debugging/stopPoints.ts";
import { openProgram } from "../debugging/testProgram.ts";
import { findRan, Ran } from "./ran.ts";
import { findRecorded, readRecording, writeRecording } from "./recordingFile.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));
const hasQemu = await hasImage();

test("an instruction ran as many times as all the blocks that have it", async () => {
  const { image } = await openProgram(FORKS);
  const code = image.mappings.find(({ permissions }) => permissions.execute)!;
  const offset = Number(code.source!.offset);
  const ran = new Ran(image.mappings, [{ offset, size: 8, times: 5 }, { offset: offset + 4, size: 4, times: 2 }, { offset: 0, size: 4, times: 9 }]);
  const at = (more: number) => ran.at((code.address + BigInt(more)) as typeof code.address);
  expect([at(0), at(3), at(4), at(7), at(8)]).toEqual([5, 5, 7, 7, 0]);
});

test("a recording keeps the file that it is about, under any name", async () => {
  const path = join(folder, "a.run");
  const bytes = await Bun.file(FORKS).bytes();
  const file: RecordedFile = { path: "/other/name", size: bytes.length, head: new Bun.CryptoHasher("sha256").update(bytes.subarray(0, 4096)).digest("hex"), blocks: [{ offset: 1, size: 2, times: 3 }] };
  await writeRecording(path, { files: [file], calls: [], lostCalls: 0 });
  const read = await readRecording(path);
  if ("problem" in read) throw new Error(read.problem);
  expect(await findRecorded(read, bytes)).toEqual(file);
  expect(await findRecorded(read, await Bun.file(SERVICE).bytes())).toBeNull();
  expect(await readRecording(FORKS)).toMatchObject({ problem: expect.stringContaining("is not a recording") });
});

/** How many times each function started, and the system calls, in a program that runs until its end or the time. */
async function record(program: string, words: string, seconds = 40) {
  const open = await openProgram(program);
  let recorded: Recorded = { files: [], calls: [], lostCalls: 0 };
  const server = await qemuProgram(open.image, program, [], { words, record: (all) => { recorded = all; } });
  const stops = await runProgram(open, program, server, async () => null, new LibraryStore(folder), { stopAt: new StopPoints(), condition: null, reads: [], stops: 9, seconds }, () => {});
  if ("problem" in stops) throw new Error(stops.problem);
  const ran = new Ran(open.image.mappings, (await findRecorded(recorded, await Bun.file(program).bytes()))!.blocks);
  const times = Object.fromEntries(findRan(open, [ran]).map(({ function: { address }, blocks }) => [open.names.ofFunction(address), blocks[0]!.times[0]]));
  return { times, calls: recorded.calls };
}

test.skipIf(!hasQemu)("a recording has all the processes, also after a crash, after exec and when the time ends them", async () => {
  const [crash, late, exec] = await Promise.all([record(FORKS, "c"), record(FORKS, "w", 5), record(STARTER, "c")]);
  expect(crash.times).toMatchObject({ main: 1, work: 3 });
  expect(late.times).toMatchObject({ main: 1, work: 2 });
  expect(exec.times).toMatchObject({ main: 2, work: 2 });
  // An x86-64 system gives no memory over 47 bits, also when that of the computer does. Go keeps other things in the bits over them.
  const mapped = crash.calls.flatMap(({ text, result }) => (text.startsWith("mmap(") && result !== null ? [BigInt(result)] : []));
  expect(mapped.length).toBeGreaterThan(3);
  expect(mapped.filter((at) => at >= 1n << 47n)).toEqual([]);
  const writes = crash.calls.filter(({ text }) => text === 'write(1,"work\\n",5)');
  expect(writes.map(({ result }) => result)).toEqual(["5", "5", "5"]);
  expect(new Set(writes.map(({ process }) => process)).size).toBe(3);
  expect(crash.calls.at(-1)).toMatchObject({ text: "exit_group(6)", result: null });
  expect(late.calls.filter(({ text }) => text.startsWith("pause("))).toHaveLength(2);
}, 180_000);

test.skipIf(!hasQemu)("the system calls show data that is in several pieces, and only the bytes that they moved", async () => {
  const { calls } = await record(PIECES, "");
  const address = expect.stringMatching(/^(readv|recvmsg|recvmmsg)\(\d+,0x[0-9a-f]+,(3|0|0x40|3,0x40,\(nil\))\)$/);
  const isOfPieces = ({ text }: { text: string }) => /^(readv|writev|sendmm?sg|recvmm?sg)\(/.test(text);
  expect(calls.filter(isOfPieces).map(({ text, result }) => [text.replace(/^((?:writev|sendmm?sg)\()\d+/, "$1N"), result])).toEqual([
    ['writev(N,["GET ","/index\\n"],2)', "11"],
    [address, '11 (["GET"," /index\\n"])'],
    ['sendmsg(N,{msg_iov=["GET ","/index\\n"]},MSG_NOSIGNAL)', "11"],
    [address, '11 (["GET"," /index\\n"])'],
    [address, expect.stringContaining("errno=11")],
    ['sendmmsg(N,[{msg_iov=["GET ","/index\\n"]},{msg_iov=["bye"]}],2,0)', "2"],
    [address, '2 (["GET"," /index\\n"],["bye"])'],
    ['sendmsg(N,{msg_name={sin_family=AF_INET,sin_port=htons(9),sin_addr=inet_addr("127.0.0.1")},16,msg_iov=["GET ","/index\\n"]},0)', "11"],
    ["sendmsg(N,0x0000000000000008,0)", expect.stringContaining("errno=14")],
  ]);
}, 180_000);

test.skipIf(!hasQemu)("a file comes out of the container also when gander ends the program, and one that is not there does not", async () => {
  const open = await openProgram(FORKS);
  let files: ReadonlyMap<string, Uint8Array> = new Map();
  const server = await qemuProgram(open.image, FORKS, [], { words: "w", results: { paths: ["/none", "/tmp", "/etc/debian_version"], give: (left) => { files = left; } } });
  await runProgram(open, FORKS, server, async () => null, new LibraryStore(folder), { stopAt: new StopPoints(), condition: null, reads: [], stops: 9, seconds: 1 }, () => {});
  expect([...files.keys()]).toEqual(["/etc/debian_version"]);
  expect(Buffer.from(files.get("/etc/debian_version")!).toString()).toMatch(/^[\w./]+\n$/);
}, 180_000);
