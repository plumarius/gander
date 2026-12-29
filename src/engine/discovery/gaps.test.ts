import { expect, spyOn, test } from "bun:test";
import type { Image } from "../../loaders/index.ts";
import { address } from "../../shared/index.ts";
import { Code } from "../code/code.ts";
import { at, discover } from "./testDiscover.ts";

/** Where the functions start, when each piece of code takes 16 bytes and the rest is padding. */
function startsOf(pieces: readonly string[], padding = "cc", image?: Partial<Image>) {
  const hex = pieces.map((piece) => piece.replaceAll(" ", "")).map((piece) => piece + padding.repeat(16).slice(0, 32 - piece.length));
  return discover(hex.join(""), image).map(({ address }) => Number(address - at(0)));
}

test("a function that nothing calls is found after the padding", () => {
  // The last one touches the one before it.
  const pieces = ["c3", "31c0 c3", `${"4831c0".repeat(5)}c3`, "c3"];
  expect(startsOf(pieces)).toEqual([0, 16, 32, 48]);
  expect(startsOf(pieces, "00")).toEqual([0, 16, 32, 48]);
  expect(startsOf(["c3", "31c0 c3"], "90")).toEqual([0, 16]);
  // 1: nop word cs:[rax + rax]; 11: nop [rax + rax]; 16: ret
  expect(startsOf(["c3 662e0f1f840000000000 0f1f440000", "c3"])).toEqual([0, 16]);
});

test("a nop that the end of the code cuts does not stop the analysis", () => {
  expect(discover("c3 0f1f").map(({ address }) => address)).toEqual([at(0)]);
});

test("what a function that nothing calls leads to is found too", () => {
  // The function at 36 is not aligned. 16: call 36, or lea rax, [36]
  expect(startsOf(["c3", "e80f000000 c3", "cccccccc c3"])).toEqual([0, 16, 36]);
  expect(startsOf(["c3", "488d050d000000 c3", "cccccccc c3"])).toEqual([0, 16, 36]);
});

test("code that nothing reaches and cannot be a function stays out", () => {
  const isFunction = (piece: string) => startsOf(["90 90 c3", piece, "c3"]).includes(16);
  expect(isFunction("90 c3")).toBeFalse(); // the first instruction is padding, so it starts at 17
  expect(isFunction("06")).toBeFalse(); // not an instruction
  expect(isFunction("ebef")).toBeFalse(); // a jump to 1, as a case of a switch has
  expect(isFunction("e900001000")).toBeFalse(); // a jump to where there is no code
  // The last instruction ends inside a function that the file has a hint of.
  const functionHints = [at(0), at(32)].map((address) => ({ address, origin: "entry" }) as const);
  expect(startsOf(["c3", `${"31c0".repeat(7)} c048`, "31c0 c3"], "cc", { functionHints })).toEqual([0, 32]);
  // It touches the code before it, so it can be a part of the same function.
  expect(startsOf([`${"31c0".repeat(7)} 90 c3`, "31c0 c3"])).toEqual([0]);
  const codeExtents = [{ start: at(0), size: 32n }];
  expect(startsOf(["c3", "31c0 c3", "c3"], "cc", { codeExtents })).toEqual([0, 32]);
});

test("code that nothing reaches and uses a register that it did not keep is a part of the function before it", () => {
  // mov rdi, rbx; call to the piece at 64; ud2: what runs after an exception, when the file does not describe the exceptions
  const cleanup = "4889df e828000000 0f0b";
  expect(startsOf(["c3", cleanup, "31c0 c3", "cc", "c3"])).toEqual([0, 32, 64]);
  expect(startsOf(["c3", "4889df e82c000000 0f0b", "31c0 c3", "cc", "cccccccc c3"])).toEqual([0, 32, 68]); // what it calls is found
  expect(startsOf(["c3", cleanup.replace("df", "c7"), "31c0 c3", "cc", "c3"])).toEqual([0, 16, 32, 64]); // mov rdi, rax: a function in assembly can get a value there
});

test("a function with many such parts is not read again for each one", () => {
  const timesRead = (parts: number) => {
    using block = spyOn(Code.prototype, "block");
    // ret, and then parts with mov rax, rbx; ret
    expect(startsOf(["c3", ...Array.from({ length: parts }, () => "4889d8 c3")])).toEqual([0]);
    return block.mock.calls.filter(([position]) => position === 0).length;
  };
  expect(timesRead(20)).toBe(timesRead(1));
});

test("a function that only a pointer leads to can jump to such a part", () => {
  // 16: mov rax, rbx; ret. 33: push rbx; pop rbx; jmp 16
  const hex = `c3 ${"cc".repeat(15)} 4889d8 c3 ${"cc".repeat(12)} 06 53 5b ebeb`;
  expect(discover(hex, { fixedAddress: true }, BigUint64Array.of(at(33))).map(({ address }) => address)).toEqual([0, 16, 33].map(at));
  expect(discover(hex).map(({ address }) => address)).toEqual([at(0)]); // without the pointer
});

test("a function whose address the code stores is found when it touches the one before it", () => {
  // 0: mov qword ptr [0x2000], 32; 11: call 16. 16: xor eax, eax, and so on until the ret at 31
  const startsWith = (last: string, stored = "20100000") => {
    const hex = `48c705f50f0000 ${stored} e800000000 ${"31c0".repeat(7)} 90 c3 ${last}`;
    return discover(hex, { fixedAddress: true }, new BigUint64Array(1)).map(({ address }) => address);
  };
  expect(startsWith("31c0 c3")).toEqual([0, 16, 32].map(at));
  expect(startsWith("31c0 c3", "01000000")).toEqual([0, 16].map(at)); // it stores another number
  expect(startsWith("31c0 31c0 c3", "22100000")).toEqual([0, 16].map(at)); // it is not at a multiple of 16
});

test("a number in the code does not split a function, and a label of a computed jump is not one", () => {
  const starts = (hex: string) => discover(hex, { fixedAddress: true }, new BigUint64Array(1)).map(({ address }) => address);
  // 0: mov qword ptr [0x2000], 48; 11: ret. 16: xor eax, eax, and so on until the ret at 56. Nothing calls it
  expect(starts(`48c705f50f0000 30100000 c3 90909090 ${"31c0".repeat(20)} c3`)).toEqual([0, 16].map(at));
  // 0: mov qword ptr [0x2000], 16; 11: mov rax, [rdi]; 14: jmp rax. 16: xor eax, eax; ret
  expect(starts("48c705f50f0000 10100000 488b07 ffe0 31c0 c3")).toEqual([at(0)]);
});

test("an import stub whose address the code stores is not tried again and again", () => {
  // 0: mov qword ptr [0x2008], 16; 15: ret. 16: jmp [0x2000]
  const imports: Image["imports"] = [{ name: "f", sourceName: "f", kind: "function", optional: false, from: { kind: "any" }, slots: [address(0x2000n)] }];
  const found = discover("48c705fd0f0000 10100000 90909090 c3 ff25ea0f0000", { fixedAddress: true, imports }, new BigUint64Array(2));
  expect(found.map(({ kind }) => kind)).toEqual(["code", "stub"]);
});

test("the part of a stub that runs only the first time is not a function", () => {
  // 16: push [rip]; jmp [rip]. 32: push 0; jmp 16
  expect(startsOf(["c3", "ff3500000000 ff2500000000", "6800000000 e9e6ffffff"])).toEqual([0]);
});

test("in an image without padding, each function starts where the one before it ends", () => {
  // 0: call 6; 5: ret; 6: call 13; 11: nop; 12: ret; 13: ret; 14: xor eax, eax; 16: ret; 17: ret
  expect(discover("e801000000 c3 e802000000 90 c3 c3 31c0 c3 c3").map(({ address }) => address)).toEqual([0, 6, 13, 14, 17].map(at));
});
