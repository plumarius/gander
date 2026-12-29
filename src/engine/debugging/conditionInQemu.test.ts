import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasImage } from "../../debugger/qemu/startQemu.ts";
import { CONDITIONS } from "../../debugger/testServer.ts";
import { type Condition, parseCondition } from "./condition.ts";
import type { FileNames } from "./expression.ts";
import { LibraryStore } from "./libraryStore.ts";
import { type MemoryQuestion, parseMemoryQuestion } from "./readMemory.ts";
import { qemuProgram } from "./qemuServer.ts";
import { type ProgramStop, type RunLimits, runProgram } from "./runProgram.ts";
import { openProgram } from "./testProgram.ts";

const folder = await mkdtemp(join(tmpdir(), "gander-"));
afterAll(() => rm(folder, { recursive: true }));

// This needs the real QEMU, which `gander run` builds the first time.
const hasQemu = await hasImage();
const open = await openProgram(CONDITIONS);
const FILE: FileNames = {
  find: (name) => open.names.find(name)[0] ?? { problem: `there is nothing at ${name}` },
  sizeAt: () => null,
  has: (at) => open.memory.read(at, 1).length === 1,
};

interface Question extends Pick<RunLimits, "writes" | "systemCalls"> { words: string; at?: readonly string[]; condition: string; stops?: number; seconds?: number }
/** `checked`: how many stops gander looked at. */
interface Answer { stops: ProgramStop[]; notes: string[]; checked: number }

/** `who`: "gander" checks the condition when QEMU does not get it. */
async function run(who: "QEMU" | "gander", { words, at = ["hot"], condition: text, stops = 60, seconds = 60, ...others }: Question): Promise<Answer> {
  const parsed = parseCondition(text, FILE);
  if ("problem" in parsed) throw new Error(parsed.problem);
  let checked = 0;
  const condition: Condition = {
    evaluate(moment) { checked++; return parsed.evaluate(moment); },
    encode: (toProcess) => (who === "QEMU" ? parsed.encode(toProcess) : null),
  };
  const places = at.map((text) => ({ text, address: text.includes(":") ? null : open.names.find(text)[0]! }));
  const reads = [parseMemoryQuestion("rsp+hit*0:8", FILE), parseMemoryQuestion("0x400000+hit:1", FILE)] as MemoryQuestion[];
  const found = await runProgram(open, CONDITIONS, await qemuProgram(open.image, CONDITIONS, [], { words }), async () => null, new LibraryStore(folder), { places, condition, reads, stops, seconds, ...others }, () => {});
  if ("problem" in found) throw new Error(found.problem);
  return { stops: found, notes: found.at(-1)!.notes, checked };
}

/** The system gives the numbers of the processes, and they are not the same in two runs. */
function withoutNumbers(stops: ProgramStop[]): ProgramStop[] {
  const numbers = [...new Set(stops.map(({ process }) => process))];
  return stops.map((stop) => ({ ...stop, process: stop.process && numbers.indexOf(stop.process) }));
}

/** Checks that both give the same, and gives what QEMU did. */
async function runBoth(question: Question): Promise<Answer> {
  const [inQemu, inGander] = await Promise.all([run("QEMU", question), run("gander", question)]);
  expect([question.condition, withoutNumbers(inQemu.stops)]).toEqual([question.condition, withoutNumbers(inGander.stops)]);
  return inQemu;
}

const isAtPlace = ({ stopped }: ProgramStop) => stopped.startsWith("it got to ");
/** How many times the program got to the places until this stop, which a read of the memory shows. */
const hitOf = ({ memory }: ProgramStop) => Number(memory[1]!.address! - 0x400000n);
const leftOut = ({ notes }: Answer) => Number(/left out (\d+) stops/.exec(notes.join("\n"))?.[1] ?? 0);
const unread = ({ notes }: Answer) => Number(/In (\d+) of them/.exec(notes.join("\n"))?.[1] ?? 0);

/** For the 48 calls of `hot(number, place, time)`. */
const CONDITIONS_OF_MANY = [
  // numbers: each comparison, sizes, signs and high bytes
  "rdi==42", "rdi!=0 && rdx<4", "rdi<2", "rdi>0x7fffffffffffffff", "rdi<=1", "rdi>=0xfffffffffffffffe", "edi==0xffffffff", "di==0xff80", "dil==0x80", "sil&1==1", "dl==5 || dh==1",
  "signed(rdi)<0", "signed(edi)==-1", "signed(di)<0", "signed(dil)<0 && signed(dil)!=-1", "signed(rdi)<rdx", "-rdi==1", "-signed(rdi)==1", "rip==hot && rdx==1", "rsp&0xf==8 && rdx==2",
  // more than 64 bits
  "rdi+1==0", "rdi+1>0xffffffffffffffff", "rdi-rdx<0", "rdi*rdi>0xffffffffffffffff", "rdi*rdi*rdi>rdx", "rdi*rdi*rdi*rdi*2==32", "0-rdi*rdi<rdi", "rdi&rdx==rdx", "signed(rdi)&-2==-2",
  // memory
  "u8[rsi]==0x61", "u16[rsi]==0x6c61", "u32[rsi]==0x68706c61", "u64[rsi]==2", "i8[rsi]<0", "i16[rsi+4]<0", "i32[rsi]==-1", "i64[rsi]==-1", "u8[rsi]!=0x61", "u64[rsi]==0 || rdx==0", "u64[rsi]==0 && rdx<20",
  "u8[u64[rsp]]!=0", "u64[total]>5", "u64[total+0]>5 && rdx<9", "u8[hot]==0x48 && rdx==3", "u8[rsi-4]==0x78", "u8[rsi+0x10000000000000000]==0x61",
  // texts
  `text[rsi]=="alpha"`, `text[rsi]!="alpha"`, `text[rsi] contains "last"`, `text[rsi]=="the last"`, `text[rsi]=="last"`, `text[rsi]=="beta\\x01\\xff"`, `text[rsi]==""`, `text[rsi] contains ""`, `text[rsi] contains "yyyy"`, `text[rsi]=="the last" || text[rsi]=="alpha" && rdx>20`,
  // the count
  "hit==7", "hit>40 && rdi!=1", "hit*2==rdx+2", "u8[rsi]==0x61 && hit>=10",
  // nothing, and all
  "rsp==0", "rsp!=0",
];

/** Those with numbers of more than 64 bits in the condition, or of more than 128 while the program runs. */
const ONLY_IN_GANDER = ["u8[rsi+0x10000000000000000]==0x61", "rdi*rdi*rdi>rdx", "rdi*rdi*rdi*rdi*2==32"];

for (let part = 0; part < 3; part++) {
  test.concurrent.skipIf(!hasQemu)(`QEMU leaves out the same stops as gander for each kind of condition, part ${part + 1} of 3`, async () => {
    for (const condition of CONDITIONS_OF_MANY.filter((_, index) => index % 3 === part)) {
      const answer = await runBoth({ words: "m", condition });
      const wanted = answer.stops.filter(isAtPlace).length;
      expect([condition, answer.stops.at(-1)!.stopped, leftOut(answer)]).toEqual([condition, "it ended with 3", 48 - wanted]);
      if (ONLY_IN_GANDER.includes(condition)) expect([condition, answer.checked]).toEqual([condition, expect.any(Number)]);
      else expect([condition, answer.checked]).toEqual([condition, wanted]); // gander looks only at what QEMU does not leave out
    }
  }, 600_000);
}

test.skipIf(!hasQemu)("memory that is not there counts, and gander decides what does not fit in a packet", async () => {
  const [missing, long] = await Promise.all([runBoth({ words: "m", condition: "u8[rsi]==0x61" }), run("QEMU", { words: "m", condition: `rdi==42 || ${Array.from({ length: 200 }, (_, i) => `rdi==${i}000`).join(" || ")}` })]);
  expect(unread(missing)).toBe(13); // four of the 14 places, in 48 calls
  expect([long.checked, leftOut(long)]).toEqual([48, 42]); // 0 and 42, three times each
}, 180_000);

test.skipIf(!hasQemu)("one arrival counts once, also when the instruction repeats, jumps to itself, or changes its own page", async () => {
  // 40 letters and the end, and then nothing to copy.
  const copies = await runBoth({ words: "i", at: ["copies_rep"], condition: "rcx==3 || hit==41" });
  expect(copies.stops.filter(isAtPlace).map(hitOf)).toEqual([38, 41]);
  expect(leftOut(copies)).toBe(40);
  const turns = await runBoth({ words: "i", at: ["turns_loop"], condition: "rcx==1" });
  expect([turns.stops.filter(isAtPlace).map(hitOf), leftOut(turns)]).toEqual([[30], 29]);
  const writes = await runBoth({ words: "i", at: ["beside_write"], condition: "hit==20" });
  expect([writes.stops.filter(isAtPlace).map(hitOf), leftOut(writes)]).toEqual([[20], 19]);
  const places = await runBoth({ words: "i", at: ["turns", "beside", "beside_write", "copies"], condition: "hit&7==1" });
  expect([places.stops.filter(isAtPlace).map(hitOf), leftOut(places)]).toEqual([[1, 9, 17, 25, 33, 41], 37]);
}, 180_000);

test.skipIf(!hasQemu)("writes and calls of the system count together with the places, and only gander sees them", async () => {
  const [writes, systemCalls] = [[{ name: "total", at: open.names.find("total")[0]!, size: 8 }], [9]]; // `mmap`
  const both = await runBoth({ words: "m", writes, condition: "hit==50 || hit==51" });
  expect([both.stops.length, leftOut(both)]).toEqual([3, 110]);
  const all = await runBoth({ words: "m", writes, systemCalls, condition: "hit&7==3" });
  expect(all.stops.length).toBeGreaterThan(10);
}, 180_000);

test.skipIf(!hasQemu)("a signal that comes all the time does not change the count", async () => {
  const timer = await run("QEMU", { words: "t 200000", condition: "hit==rdi && rdi>=199999" });
  expect([timer.stops.filter(isAtPlace).map(hitOf), leftOut(timer), timer.checked]).toEqual([[199999, 200000], 199998, 2]);
  // A call of the system that a signal interrupts starts again, and that is the same arrival.
  const calls = await Promise.all((["QEMU", "gander"] as const).map((who) => run(who, { words: "r", at: ["reads_call"], condition: "hit==5" })));
  expect(calls.map((answer) => [answer.stops.filter(isAtPlace).map(hitOf), leftOut(answer)])).toEqual([[[5], 4], [[5], 4]]);
}, 180_000);

test.skipIf(!hasQemu)("threads that get there at the same moment have one number each", async () => {
  // Which thread is first is not the same in two runs.
  const [numbers, last, atomic, all] = await Promise.all([
    run("QEMU", { words: "p", condition: "rdi==50" }), run("QEMU", { words: "p", condition: "hit>=390" }),
    run("QEMU", { words: "p", at: ["adds_lock"], condition: "hit==400" }), run("QEMU", { words: "p", at: ["hot", "adds_lock"], condition: "hit&63==0" }),
  ]);
  for (const { stops } of [numbers, last, atomic, all]) expect(stops.at(-1)!.stopped).toBe("it ended with 4");
  expect([numbers.stops.filter(isAtPlace).length, leftOut(numbers)]).toEqual([4, 396]);
  expect([last.stops.filter(isAtPlace).map(hitOf).sort(), leftOut(last)]).toEqual([Array.from({ length: 11 }, (_, i) => 390 + i), 389]);
  expect([atomic.stops.filter(isAtPlace).length, leftOut(atomic)]).toEqual([1, 399]);
  expect([all.stops.filter(isAtPlace).map(hitOf).sort((a, b) => a - b), leftOut(all)]).toEqual([Array.from({ length: 12 }, (_, i) => 64 * (i + 1)), 788]);
}, 180_000);

test.skipIf(!hasQemu)("a process that fork made counts from the start, and a program after exec goes on", async () => {
  const forks = await runBoth({ words: "f", condition: "hit==15" });
  expect([forks.stops.filter(isAtPlace).map(({ process }) => process).length, leftOut(forks)]).toEqual([2, 38]);
  const never = await runBoth({ words: "f", condition: "rdi==99" });
  expect([never.stops.map(({ stopped }) => stopped), leftOut(never)]).toEqual([["it ended with 0"], 40]);
  const exec = await runBoth({ words: "e", condition: "hit==30" });
  expect([exec.stops.filter(isAtPlace).map(hitOf), leftOut(exec), exec.stops.at(-1)!.stopped]).toEqual([[30], 39, "it ended with 7"]);
  const missing = await runBoth({ words: "e", condition: "u8[rdi]==0" });
  expect([leftOut(missing), unread(missing)]).toEqual([40, 40]);
}, 180_000);

test.skipIf(!hasQemu)("the last stop has the counts, however the program ends", async () => {
  const aborted = await runBoth({ words: "k 0", condition: "rdi==99" });
  expect([aborted.stops.map(({ stopped }) => stopped), leftOut(aborted)]).toEqual([["SIGABRT", "SIGABRT ended it"], 10]);
  const library = await runBoth({ words: "l", at: ["libc:strtol"], condition: `text[rdi]=="12"` });
  expect([library.stops.filter(isAtPlace).length, leftOut(library)]).toEqual([3, 9]);
  const late = await run("QEMU", { words: "w", condition: "rdi==2", seconds: 2 });
  expect(late.stops.map(({ stopped }) => stopped)).toEqual(["it was stopped while it ran, and not by --at"]);
  expect(leftOut(late)).toBeGreaterThan(10_000);
  // Nobody can say how many there were.
  const killed = await run("QEMU", { words: "k 9", condition: "rdi==5" });
  expect(killed.notes.join("\n")).toContain("a process ended without a word");
  expect(killed.notes.join("\n")).not.toContain("it did not get to");
}, 180_000);
