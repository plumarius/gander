import { expect, test } from "bun:test";
import { address } from "../../shared/index.ts";
import { integerBytes } from "../run/integers.ts";
import { REGISTERS } from "../run/liveValues.ts";
import { parseCondition } from "./condition.ts";
import { evaluateNumber, type Moment } from "./evaluate.ts";
import type { FileNames } from "./expression.ts";
import { parseMemoryQuestion } from "./readMemory.ts";

/** The file has `counter` at 0x4000, `table` at 0x4010 and `shop::r8` at 0x4020. The process has the file 0x10000 bytes later. */
const PLACES = new Map([["counter", 0x4000n], ["table", 0x4010n], ["shop::r8", 0x4020n]]);
const FILE: FileNames = {
  find: (name) => (PLACES.has(name) ? address(PLACES.get(name)!) : { problem: `there is nothing at ${name}` }),
  sizeAt: (at) => (at === 0x4000n ? 8 : null),
  has: (at) => at >= 0x4000n && at < 0x4100n,
};
const memory = new Uint8Array(0x100);
memory.set(integerBytes(5n), 0); // counter
memory.set([1, 0, 0, 0, 0xfe, 0xff, 0xff, 0xff], 0x10); // table
memory.set(integerBytes(0x14050n), 0x40); // a pointer to the text
memory.set(Buffer.from("GET /key\0"), 0x50);

/** rdi is 0x14040, which has a pointer to a text. rsi is -1, rdx is 1 and the others are 0. */
const moment: Moment = {
  registers: new Map([...REGISTERS, "rip"].map((name) => [name, integerBytes({ rdi: 0x14040n, rsi: -1n, rdx: 1n, rax: 0xabcd_1280n }[name] ?? 0n)])),
  read: async (at, size) => {
    const start = Number(at) - 0x14000;
    if (start < 0 || start >= 0x1000 || start + size > 0x1000) return null;
    return Uint8Array.from({ length: size }, (_, i) => memory[start + i] ?? 0);
  },
  toProcess: (at) => address(at + 0x10000n),
  hit: 3,
};

async function holds(text: string): Promise<boolean | null> {
  const condition = parseCondition(text, FILE);
  if ("problem" in condition) throw new Error(condition.problem);
  return condition.evaluate(moment);
}
const problem = (text: string) => (parseCondition(text, FILE) as { problem: string }).problem;

test("a condition compares registers, memory, texts and the number of the stop", async () => {
  for (const text of [
    "rdx==1", "rdi==0x14040", "rdi>rdx", "rsi>rdi", "RDX == 1", "eax==0xabcd1280", "ax==0x1280", "al==0x80", "ah==0x12", "sil==255", "r8b==0", "rdi&0xf==0", "rdi-rsi<0", "2*3+1==rdx+6", "10-3-2==rdx+4",
    "u64[counter]==5", "u32[table]==1", "u32[table+rdx*4]==0xfffffffe", "i32[table+rdx*4]==-2", "i32[table+4]<0", "u64[0x4000]==5", "u64[0x14000]==5", "u8[shop::r8]==0", "rdi==counter+0x40", "u8[u64[rdi]]==0x47",
    "signed(rsi)==-1", "signed(esi)<0", "signed(al)<0", "signed(u8[table+4])==-2", "signed(eax)<rdx",
    `text[u64[rdi]]=="GET /key"`, `text[u64[rdi]] contains "key"`, `text[u64[rdi]+4]!="key"`, `text[u64[rdi]]=="\\x47ET\\x20/key"`, `text[counter+0x54]=="/key" && rdx==1`,
    "hit>=3", "rdx==9 || hit==3", "rdx==1 && (hit==1 || hit==3)", "rdx==1 || rdx==2 && hit==9", "rdx==1 || u8[0]==0", "u8[0]==0 || rdx==1",
  ]) expect([text, await holds(text)]).toEqual([text, true]);
  for (const text of ["rdx!=1", "u64[counter]!=5", "rdi==counter", "hit==2", `text[u64[rdi]]=="GET"`, "rdx==2 && u8[0]==0", "u8[0]==0 && rdx==2"]) expect([text, await holds(text)]).toEqual([text, false]);
});

test("memory that the process does not have is not a zero", async () => {
  for (const text of ["u8[0]==0", "u8[0]!=5", `text[0]!="a"`, "u8[u64[8]]==0", "u8[0]==0 || rdx==2", "u8[0]==0 && rdx==1"]) expect([text, await holds(text)]).toEqual([text, null]);
});

test("a condition that nobody means says what to write", () => {
  expect(problem("counter==5")).toContain("counter is an address. Its value is u64[counter]");
  expect(problem("edi<0")).toContain("edi is never negative. signed(edi) can be");
  expect(problem("-1==rdi")).toContain("signed(rdi)");
  expect(problem("0>rdi")).toContain("signed(rdi)");
  expect(problem("u32[rdi]>=0")).toContain("i32[rdi] can be");
  expect(problem("u32(rdi)==5")).toContain("u32[rdi]");
  expect(problem("dword[rdi]==5")).toContain("It can be u8");
  expect(problem("rdi=5")).toContain("Use ==");
  expect(problem(`rdi=="GET"`)).toContain("text[rdi]");
  expect(problem("text[rdi]==5")).toContain("in quotes");
  expect(problem(`text[rdi]<"a"`)).toContain("does not compare texts");
  expect(problem("rdi==7ffe")).toContain("starts with 0x");
  expect(problem("nothing==rdi")).toContain("there is nothing at nothing");
  for (const text of ["", "rdi", "rdi==", "==5", "rdi==5 5", "(rdi==5", "u8[rdi==5", "rdi==5 && 7", "rdi==5==5", "rdi ? 5", "1==1", "text[rdi] contains key"]) expect(problem(text)).toStartWith(`${text} is not a condition: `);
});

test("what to read is a place, with a size", async () => {
  const read = async (text: string) => {
    const question = parseMemoryQuestion(text, FILE);
    if ("problem" in question) throw new Error(question.problem);
    return [await evaluateNumber(question.at, moment), await evaluateNumber(question.size, moment), question.isCode];
  };
  expect(await read("rdi:rdx")).toEqual([0x14040n, 1n, false]);
  expect(await read("rdi-0x10+8:0x20")).toEqual([0x14038n, 32n, false]);
  expect(await read("rip:20i")).toEqual([0n, 20n, true]);
  expect(await read("counter")).toEqual([0x14000n, 8n, false]); // all of it
  expect(await read("0x4000")).toEqual([0x14000n, 8n, false]);
  expect(await read("0x7ffe10")).toEqual([0x7ffe10n, 32n, false]); // the file does not have it
  expect(await read("table+rdx*4:4")).toEqual([0x14014n, 4n, false]);
  expect(await read("shop::r8")).toEqual([0x14020n, 32n, false]);
  expect(await read("u64[rdi]:u32[table]")).toEqual([0x14050n, 1n, false]);
  expect(parseMemoryQuestion("rdi:0x10000=a=b.bin", FILE)).toMatchObject({ text: "rdi", file: "a=b.bin", size: { value: 0x10000n } });
  expect(parseMemoryQuestion("counter=out", FILE)).toMatchObject({ text: "counter", file: "out", size: { value: 8n } });
  expect(parseMemoryQuestion("rdi:8", FILE)).toMatchObject({ file: null });
  for (const text of ["rip:20i=out", "rsp:0x1000001=out", "rsp:0=out", "rsp:8=", "=out", "7ffe10", "rsp:x", "rsp:", ":8", "counter:4:4", " ", "", "nothing:8", "rsp:4097", "rsp:0", "u32[rdi]:4", "text[rdi]", "rdi==5"]) expect(parseMemoryQuestion(text, FILE)).toEqual({ problem: expect.stringContaining("is not something to read") });
});
