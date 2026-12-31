import { afterAll, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CRASH, PROGRAM, qemu, RACING, serverCommand, SIGNALS, SMALL, STORES } from "../../debugger/testServer.ts";
import { type Address, hex } from "../../shared/index.ts";
import { afterPrologue } from "./afterPrologue.ts";
import { DebugSession } from "./debugSession.ts";
import { LibraryStore } from "./libraryStore.ts";
import { qemuProgram, readServer } from "./qemuServer.ts";
import { type MemoryQuestion, parseMemoryQuestion } from "./readMemory.ts";
import { runProgram } from "./runProgram.ts";
import { placeAt, StopPoints } from "./stopPoints.ts";
import { NO_FILE, open, openProgram, stopAt } from "./testProgram.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));

test("a program gives each stop with what it has, and what it wrote at the end", async () => {
  const log = join(folder, "log");
  const small = await openProgram(SMALL);
  const start = small.functions.addresses(0, 100).find((at) => small.names.ofFunction(at) === "twice")!;
  const ready = afterPrologue(small, start);
  const stops = await runProgram(small, SMALL, serverCommand("qemu-run", log, qemu("small")), async () => null, new LibraryStore(folder), { stopAt: stopAt(small, SMALL, hex(start), hex(ready)), condition: null, reads: [parseMemoryQuestion("rsp:4", NO_FILE) as MemoryQuestion], stops: 9, seconds: 60 }, () => {});
  if ("problem" in stops) throw new Error(stops.problem);
  while (!(await Bun.file(log).exists())) await Bun.sleep(20);
  // The first instruction of the function still has old bytes in the place of the argument.
  expect(stops.map(({ address, variables }) => ({ address, variables }))).toEqual([
    { address: start, variables: ["number = (not set yet)"] }, { address: ready, variables: ["number = 1"] },
    { address: start, variables: ["number = (not set yet)"] }, { address: ready, variables: ["number = 2"] },
    { address: null, variables: [] },
  ]);
  const [first] = stops;
  expect(first!.calls.slice(0, 2)).toEqual([{ where: "twice", address: start }, { where: expect.stringMatching(/^_start\+0x/), address: expect.anything() }]);
  expect(first!.registers).toContainEqual({ label: "rdi", value: "0x1", meaning: null });
  expect(first!.memory).toMatchObject([{ read: "rsp", bytes: { length: 4 }, problem: null }]);
  expect(stops.at(-1)).toMatchObject({ stopped: "it ended with 6", output: expect.arrayContaining(["ready"]), notes: [] });
});

test("a program goes on after a signal, and one that is gone without a word keeps its stops", async () => {
  const signals = await openProgram(SIGNALS);
  const stops = await runProgram(signals, SIGNALS, serverCommand("qemu-signals", join(folder, "signals"), qemu("signals")), async () => null, new LibraryStore(folder), { stopAt: new StopPoints(), condition: null, reads: [], stops: 9, seconds: 60 }, () => {});
  if ("problem" in stops) throw new Error(stops.problem);
  expect(stops.map(({ stopped }) => stopped)).toEqual(["SIGUSR1", "SIGTRAP"]);
  const [, trap] = stops;
  expect(trap!.calls[0]).toEqual({ where: hex(trap!.address!), address: trap!.address }); // no function has the code after int3
  expect(trap!.notes).toEqual(["the connection ended after this stop"]);
});

test("a program that its loader cannot start says why", async () => {
  const onlyLoader = "mkdir -p /tmp/root/lib64 && cp /usr/x86_64-linux-gnu/lib64/ld-linux-x86-64.so.2 /tmp/root/lib64/ && ";
  const answer = await runProgram(await openProgram(CRASH), CRASH, serverCommand("qemu-no-libraries", join(folder, "no-libraries"), onlyLoader + qemu("crash").replace("/usr/x86_64-linux-gnu", "/tmp/root")), async () => null, new LibraryStore(folder), { stopAt: new StopPoints(), condition: null, reads: [], stops: 9, seconds: 60 }, () => {});
  expect(answer).toEqual({ problem: expect.stringMatching(/^the program ended before its first instruction: .*error while loading shared libraries: libc\.so\.6/s) });
});

test("the last stop says why there are no more, and which places the program did not get to", async () => {
  const small = await openProgram(SMALL);
  const start = small.functions.addresses(0, 100).find((at) => small.names.ofFunction(at) === "twice")!;
  const places = [placeAt({ path: SMALL, address: start }, "twice"), placeAt({ path: SMALL, address: afterPrologue(small, start) }, "later")];
  const stops = await runProgram(small, SMALL, serverCommand("qemu-run", join(folder, "limit"), qemu("small")), async () => null, new LibraryStore(folder), { stopAt: new StopPoints(places), condition: null, reads: [], stops: 1, seconds: 60 }, () => {});
  if ("problem" in stops) throw new Error(stops.problem);
  expect(stops.map(({ notes }) => notes)).toEqual([["gander ended it at stop 1. --stops gives it more", "it did not get to later"]]);
});

test("each time that one of two threads gets to a place is one stop, also when they get there together", async () => {
  const racing = await openProgram(RACING);
  const stops = await runProgram(racing, RACING, serverCommand("qemu-racing", join(folder, "racing"), qemu("racing")), async () => null, new LibraryStore(folder), { stopAt: stopAt(racing, RACING, "work"), condition: null, reads: [], stops: 99, seconds: 60 }, () => {});
  if ("problem" in stops) throw new Error(stops.problem);
  const last = stops.pop();
  expect(last!.stopped).toBe("it ended with 8");
  expect(stops.map(({ variables }) => variables[0]).sort()).toEqual([1, 1, 2, 2, 3, 3, 4, 4].map((number) => `number = ${number}`));
});

test("a place can be a function of a library, and an unknown one says where gander looked", async () => {
  const crash = await openProgram(CRASH);
  const values = join(CRASH, "../../elf/values.so"); // in the place of libc
  const started = await DebugSession.start(crash, CRASH, serverCommand("qemu", join(folder, "library"), qemu("crash")), new StopPoints(), async () => values, new LibraryStore(folder));
  if ("problem" in started) throw new Error(started.problem);
  const { run } = started;
  expect(await run.findFunction("count", "libc")).toEqual({ path: values, address: 0x15f0n as Address, others: [] });
  expect(await run.findFunction("count", "lib")).toEqual({ problem: "the program has no library lib" });
  expect(await run.findFunction("nothing", null)).toEqual({ problem: "there is no function nothing in the program, and not in libc.so.6, ld-linux-x86-64.so.2. No name has these letters. The command imports shows what the file uses of libraries. An address works too" });
  await run.stop();
});

test("a function on one line of the source has its arguments after the instructions that keep them", async () => {
  const crash = await openProgram(join(CRASH, "../oneline"));
  const placeOf = (name: string) => Number(afterPrologue(crash, crash.names.find(name)[0]!) - crash.names.find(name)[0]!);
  // The places come from llvm-objdump.
  expect(["add", "scale", "_start"].map(placeOf)).toEqual([0xb, 0xd, 0]);
});

test("qemu has the arguments of the program, and any other text is a server", async () => {
  expect(await readServer("qemu a 'b c'", open.image, "/x/a.out", [])).toEqual({ path: "/x/a.out", words: "a 'b c'", input: null, variables: [], peers: [], isRoot: false, loader: "/lib64/ld-linux-x86-64.so.2", system: null, libraries: new Map(), temporary: expect.any(String), record: null, results: null, onOutput: null });
  expect(await readServer("qemu-x86_64 a", open.image, "/x/a.out", [])).toBe("qemu-x86_64 a");
  expect(await readServer("box:5000", open.image, "/x/a.out", [])).toBe("box:5000");
  expect((await qemuProgram(open.image, PROGRAM, [folder])).system).toBeNull(); // it does not have the loader
  const { image } = await openProgram(STORES); // a static program has no loader, and it can start other programs of the system
  await mkdir(join(folder, "firmware/etc"), { recursive: true });
  expect((await qemuProgram(image, STORES, [folder, join(folder, "firmware")])).system).toBe(join(folder, "firmware"));
  await mkdir(join(folder, "root/lib"), { recursive: true });
  await mkdir(join(folder, "root/lib64"));
  await Bun.write(join(folder, "root/lib/ld-2.13.so"), "");
  await symlink("/lib/ld-2.13.so", join(folder, "root/lib64/ld-linux-x86-64.so.2")); // it starts at the root of that system
  expect((await qemuProgram(open.image, PROGRAM, [folder, join(folder, "root")])).system).toBe(join(folder, "root"));
  const systemOf = async (...places: string[]) => (await qemuProgram(open.image, PROGRAM, places.map((place) => join(folder, place)))).system;
  expect(await systemOf("root/lib")).toBe(join(folder, "root"));
  expect(await systemOf("root/lib/ld-2.13.so")).toBe(join(folder, "root")); // one library is enough
  await mkdir(join(folder, "merged/usr/lib64"), { recursive: true });
  await Bun.write(join(folder, "merged/usr/lib64/ld-linux-x86-64.so.2"), "");
  expect(await systemOf("merged/usr/lib")).toBe(join(folder, "merged/usr"));
  await symlink("usr/lib64", join(folder, "merged/lib64"));
  expect(await systemOf("merged/usr/lib")).toBe(join(folder, "merged"));
  expect(await systemOf("merged/usr/lib", "root")).toBe(join(folder, "root")); // the user gave this one
});

test("a program gets the libraries that its system does not have, and never another libc", async () => {
  const files = join(import.meta.dir, "../../../tests/fixtures/emulation");
  const [alone, system] = [join(folder, "alone"), join(folder, "whole")];
  for (const name of ["app", "libshapes.so"]) await cp(join(files, name), join(alone, name));
  await cp(join(files, "libbase.so.1"), join(system, "usr/lib/libbase.so.1"));
  await cp(PROGRAM, join(alone, "libc.so.6")); // any file with the name
  await mkdir(join(system, "lib64"));
  await Bun.write(join(system, "lib64/ld-linux-x86-64.so.2"), "");
  const { image } = await openProgram(join(alone, "app"));
  const given = async (...places: string[]) => [...(await qemuProgram(image, join(alone, "app"), places)).libraries];
  expect(await given()).toEqual([]);
  expect(await given(alone)).toEqual([["libshapes.so", join(alone, "libshapes.so")]]);
  expect(await given(alone, system)).toEqual([["libshapes.so", join(alone, "libshapes.so")]]);
});
