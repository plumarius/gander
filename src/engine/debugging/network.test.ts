import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Peer } from "../../debugger/index.ts";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { NETWORK } from "../../debugger/testServer.ts";
import { DebugSession } from "./debugSession.ts";
import { LibraryStore } from "./libraryStore.ts";
import { qemuProgram } from "./qemuServer.ts";
import { runProgram } from "./runProgram.ts";
import { openProgram } from "./testProgram.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));

// This needs the real QEMU, which `gander run` builds the first time.
const [hasQemu, canBeRoot] = await Promise.all([hasImage(), hasImage(true)]);

type Given = Pick<Peer, "kind" | "port"> & Partial<Peer>;

async function run(words: string, peers: readonly Given[], { size = 20000, seconds = 60, isRoot = false, at = null as string | null, stops = 9 } = {}) {
  const file = join(folder, `${size}`);
  await Bun.write(file, "answer".padEnd(size, ".").slice(0, size));
  const open = await openProgram(NETWORK);
  const program = await qemuProgram(open.image, NETWORK, [folder], { words, isRoot, peers: peers.map((peer) => ({ protocol: "any", files: [file], ...peer })) });
  const all = await runProgram(open, NETWORK, program, async () => null, new LibraryStore(folder), { places: at === null ? [] : [{ text: at, address: open.names.find(at)[0]! }], condition: null, reads: [], stops, seconds }, () => {});
  if ("problem" in all) throw new Error(all.problem);
  const { stopped, output, answers, notes } = all.at(-1)!;
  return { count: all.length, stopped, output, answers: answers.map(({ file, bytes }) => [basename(file), Buffer.from(bytes).toString()]), notes };
}

const TO_SERVER = [{ kind: "send", port: 6969 }] as const;
const WAITS = "gander ended it when it waited for more after its answer to --send";
const LATE = "gander ended it after 1 s. --seconds gives it more";

test.skipIf(!hasQemu)("a server of UDP gets the file as one packet, and its answer can come from another port", async () => {
  const [user, empty] = await Promise.all([run("server", TO_SERVER, { at: "answer" }), run("server", TO_SERVER, { size: 0 })]);
  // The process that answers is a stop too, so gander still follows it.
  expect(user).toMatchObject({ count: 2, output: [], answers: [[expect.any(String), "20000 bytes, user the same\n"]], notes: [WAITS] });
  expect(empty).toMatchObject({ output: [], answers: [[expect.any(String), "0 bytes, user the same\n"]], notes: [WAITS] });
}, 180_000);

test.skipIf(!hasQemu)("several files are one conversation: each one goes after the answer to the one before, to the port that answered", async () => {
  const files = ["first", "second"].map((name) => join(folder, name));
  await Promise.all(files.map((file, i) => Bun.write(file, ["first", "second"][i]!)));
  const [udp, tcp] = await Promise.all([run("transfer", [{ kind: "send", port: 6969, files }]), run("login", [{ kind: "send", port: 2121, files }])]);
  for (const { stopped, notes } of [udp, tcp]) expect({ stopped, notes }).toEqual({ stopped: "it ended with 0", notes: [] });
  expect(udp).toMatchObject({ output: ["then second"], answers: [["first", "next"], ["second", "done"]] });
  expect(tcp).toMatchObject({ output: ["got first", "got second"], answers: [["first", "password?"]] });
}, 180_000);

test.skipIf(!hasQemu)("the next file waits while the program is stopped before it reads or answers", async () => {
  const files = ["first", "second"].map((name) => join(folder, `slow-${name}`));
  await Promise.all(files.map((file, i) => Bun.write(file, ["first", "second"][i]!)));
  const resume = DebugSession.prototype.resume;
  // More than the second that talk.c waits for an answer.
  const slow = spyOn(DebugSession.prototype, "resume").mockImplementation(async function (this: DebugSession, how) {
    await Bun.sleep(1500);
    return resume.call(this, how);
  });
  try {
    const tcp = (at: string) => run("login", [{ kind: "send", port: 2121, files }], { at });
    const all = await Promise.all([tcp("recv"), tcp("send"), run("transfer", [{ kind: "send", port: 6969, files }], { at: "sendto" })]);
    for (const { stopped } of all) expect(stopped).toBe("it ended with 0");
    expect(all.map(({ output }) => output)).toEqual([["got first", "got second"], ["got first", "got second"], ["then second"]]);
    expect(all.map(({ answers }) => answers)).toEqual([[["slow-first", "password?"]], [["slow-first", "password?"]], [["slow-first", "next"], ["slow-second", "done"]]]);
  } finally {
    slow.mockRestore();
  }
}, 180_000);

test.skipIf(!hasQemu)("a client of UDP gets the file for each packet", async () => {
  const twice = ["20000 bytes: answer", "20000 bytes: answer"];
  for (const protocol of ["any", "udp"] as const) expect(await run("client", [{ kind: "serve", port: 5353, protocol }])).toEqual({ count: 1, stopped: "it ended with 0", output: twice, answers: [], notes: [] });
}, 180_000);

test.skipIf(!hasQemu)("a port with UDP and TCP gets the one that the user says, also when it only takes IPv6", async () => {
  const [udp, tcp] = await Promise.all((["udp", "tcp"] as const).map((protocol) => run("both", [{ kind: "send", port: 5353, protocol }], { seconds: 1 })));
  expect(udp).toMatchObject({ output: ["UDP"], notes: [LATE] });
  expect(tcp).toMatchObject({ output: ["TCP"], notes: [LATE] });
}, 180_000);

test.skipIf(!hasQemu)("the last stop says which files nobody got, and why", async () => {
  const [nobody, large] = await Promise.all([run("nothing", [...TO_SERVER, { kind: "serve", port: 80 }], { seconds: 1 }), run("server", TO_SERVER, { size: 66000, seconds: 1 })]);
  expect(nobody.notes).toEqual([LATE, "nobody got the file of --send: nothing listened at the port 6969, or the run ended right then", "nobody got the file of --serve: nothing connected to 127.0.0.1:80"]);
  expect(large.notes).toEqual([LATE, "nobody got the file of --send for the port 6969: Message too long"]);
}, 180_000);

test.skipIf(!canBeRoot)("a server of root can change its user", async () => {
  expect(await run("server", TO_SERVER, { at: "answer", isRoot: true })).toMatchObject({ count: 2, output: [], answers: [[expect.any(String), "20000 bytes, user changed\n"]], notes: [WAITS] });
}, 180_000);

test.skipIf(!canBeRoot)("gander follows a process that has another root and another user", async () => {
  expect(await run("jail", [], { at: "in_jail", isRoot: true })).toMatchObject({ count: 2, stopped: "it ended with 0", output: ["in the jail"] });
}, 180_000);
