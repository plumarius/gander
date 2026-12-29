import { expect, test } from "bun:test";
import { address } from "../../shared/index.ts";
import { parseCondition } from "./condition.ts";
import type { FileNames } from "./expression.ts";

/** The file has `counter` at 0x4000. */
const FILE: FileNames = { find: (name) => (name === "counter" ? address(0x4000n) : { problem: `there is nothing at ${name}` }), sizeAt: () => 8, has: () => true };
const isThere = (at: bigint) => address(at + 0x10000n);

/** What QEMU gets, in hexadecimal. null: only gander can check it. */
function codeOf(text: string, toProcess: (at: bigint) => ReturnType<typeof address> | null = isThere): string | null {
  const condition = parseCondition(text, FILE);
  if ("problem" in condition) throw new Error(condition.problem);
  return condition.encode(toProcess)?.toHex() ?? null;
}

test("QEMU gets each operation after its values", () => {
  const constant = (hex: string) => `01${hex.padEnd(16, "0")}`;
  const [rax, rdi, hit] = ["02000008", "02050008", "03"];
  const codes: Record<string, string> = {
    "rdi==5": `${rdi}${constant("05")}0b`,
    "ah!=1": `02000101${constant("01")}0c`,
    "eax<2": `02000004${constant("02")}0d`,
    "rip>rax": `02100008${rax}0e`,
    "hit<=3": `${hit}${constant("03")}0f`,
    "hit>=0xffffffffffffffff": `${hit}${constant("ffffffffffffffff")}10`,
    "-rdi+1==rdi-1": `${rdi}06${constant("01")}07${rdi}${constant("01")}080b`,
    "rdi*2==rdi&1": `${rdi}${constant("02")}09${rdi}${constant("01")}0a0b`,
    "signed(edi)==0": `020500040504${constant("")}0b`,
    "u16[rdi]==0": `${rdi}040200${constant("")}0b`,
    "i32[rdi]==0": `${rdi}040401${constant("")}0b`,
    "u64[counter]==0": `${constant("004001")}040800${constant("")}0b`,
    "text[rdi]==\"ab\"": `${rdi}1102006162`,
    "text[rdi]!=\"ab\"": `${rdi}1202006162`,
    "text[rdi] contains \"\"": `${rdi}130000`,
    "hit==1 || hit==2 && hit==3": `${hit}${constant("01")}0b${hit}${constant("02")}0b${hit}${constant("03")}0b1415`,
  };
  for (const [text, code] of Object.entries(codes)) expect([text, codeOf(text)]).toEqual([text, code]);
});

test("an address that the process does not have yet is not a number", () => {
  expect(codeOf("u8[counter]==0", () => null)).toBe(`0004010001${"00".repeat(8)}0b`);
});

test("gander keeps what QEMU cannot check", () => {
  expect(codeOf("rdi==0x10000000000000000")).toBeNull(); // more than 64 bits
  const join = (count: number) => Array.from({ length: count }, () => "hit==1").join(" || ");
  expect([codeOf(join(166))?.length, codeOf(join(167))]).toEqual([2 * (166 * 11 + 165), null]);
  expect([codeOf(`text[rdi]=="${"a".repeat(1993)}"`)?.length, codeOf(`text[rdi]=="${"a".repeat(1994)}"`)]).toEqual([4000, null]);
  const nested = (depth: number) => `${"(".repeat(depth)}hit${")".repeat(depth)}==1`;
  expect(codeOf(nested(40))).not.toBeNull(); // no value waits for another one
  const deep = (depth: number) => `${"hit+(".repeat(depth)}hit${")".repeat(depth)}==1`;
  expect([codeOf(deep(31))?.length, codeOf(deep(32))]).toEqual([2 * (32 + 31 + 10), null]);
});
