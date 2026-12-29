import { expect, test } from "bun:test";
import { address } from "../shared/index.ts";
import { openDecoder } from "./index.ts";

const decoder = await openDecoder();
const start = address(0xffffffff81000000n);
const load = (hex: string) => decoder.load(start, Uint8Array.fromHex(hex.replaceAll(" ", "")));

test("each instruction says where the program goes next", () => {
  // je +2; call +0; jmp rax
  expect(load("7402 e800000000 ffe0 90").block(0).map(({ offset, size, flow }) => ({ offset, size, flow }))).toEqual([
    { offset: 0, size: 2, flow: { kind: "conditionalJump", to: address(start + 4n), condition: "equal" } },
    { offset: 2, size: 5, flow: { kind: "call", to: address(start + 7n) } },
    { offset: 7, size: 2, flow: { kind: "jump", to: null } },
  ]);
  for (const [bytes, kind] of [["c3", "return"], ["0f0b", "stop"], ["cc", "stop"], ["06", "invalid"]] as const) {
    expect(load(`${bytes} 90`).block(0).map(({ flow }) => flow)).toEqual([{ kind }]);
  }
});

test("memory is the address in the image, and not one in the thread or in a register", () => {
  // lea rax, [rip+0x10]; mov rax, fs:[0x28]; mov rax, [rbx+8]; jmp [rip-6]
  const code = load("488d0510000000 64488b042528000000 488b4308 ff25faffffff");
  expect(code.block(0).map(({ memory }) => memory)).toEqual([address(start + 0x17n), null, null, address(start + 0x14n)]);
  expect(code.text(16)).toEqual({ mnemonic: "mov", operands: "rax, qword ptr [rbx + 8]" });
});

test("the instructions of a switch say what they do with the registers", () => {
  // cmp sil, 0xf0; ja +0; movzx eax, sil; lea rcx, [rip+0x10]; movsxd rax, dword [rcx+rax*4]; add rax, rcx; jmp rax
  const code = load("4080fef0 7700 400fb6c6 488d0d10000000 48630481 4801c8 ffe0");
  expect(code.block(0).map(({ operation }) => operation)).toEqual([
    { kind: "compareRegister", register: 6, with: 0xf0n, width: 1 },
    { kind: "other" },
    { kind: "copy", to: 0, from: 6, width: 1, signTo: null },
    { kind: "address", to: 1, of: { base: null, index: null, scale: 1, displacement: start + 0x21n } },
    { kind: "load", to: 0, from: { base: 1, index: 0, scale: 4, displacement: 0n }, width: 4, signTo: 8 },
    { kind: "add", to: 0, from: 1 },
    { kind: "jumpToRegister", register: 0 },
  ]);
  const [compare, jump] = code.block(0);
  expect(jump!.flow).toMatchObject({ condition: "above" });
  expect([compare!.writesFlags, jump!.writesFlags]).toEqual([true, false]);
  // xor eax, eax; mov dword [rbx], eax; mov rax, fs:[0x28]
  expect(load("31c0 8903 64488b042528000000").block(0).map(({ operation, writes, writesMemory }) => [operation.kind, writes, writesMemory])).toEqual([
    ["xorRegister", 1, false], ["store", 0, true], ["other", 1, false],
  ]);
  // sub ecx, 0x1f compares before it changes the register.
  expect(load("83e91f").block(0).map(({ operation, writes }) => [operation, writes])).toEqual([[{ kind: "compareRegister", register: 1, with: 0x1fn, width: 4 }, 2]]);
  // cdqe is movsxd rax, eax.
  expect(load("4898").block(0).map(({ operation, writes }) => [operation, writes])).toEqual([[{ kind: "copy", to: 0, from: 0, width: 4, signTo: 8 }, 1]]);
  // mov eax, ds; mov cr0, rax: these registers are not general. mov ecx, 0x2000 is a fixed address.
  expect(load("8cd8 0f22c0 b900200000").block(0).map(({ operation }) => operation)).toEqual([
    { kind: "other" }, { kind: "other" }, { kind: "address", to: 1, of: { base: null, index: null, scale: 0, displacement: 0x2000n } },
  ]);
});

test("a system call changes the register of its result, and the two that the processor uses", () => {
  // syscall; int 0x80
  expect(load("0f05 cd80").block(0).map(({ writes }) => writes)).toEqual([0b1000_0000_0011, 1]);
});

test("an instruction that computes says from which two values", () => {
  const register = (number: number) => ({ kind: "register", register: number });
  const number = (value: bigint) => ({ kind: "number", value });
  // cmp dword [rdi], -1; test al, al; imul eax, ecx, 0x64; shl rax, 5; neg edx; dec dword [rdi]; lea eax, [rdi+rsi]
  expect(load("833fff 84c0 6bc164 48c1e005 f7da ff0f 8d0437").block(0).map(({ arithmetic }) => arithmetic as unknown)).toEqual([
    { operator: "compare", left: { kind: "memory" }, right: number(-1n), width: 4, to: null },
    { operator: "test", left: register(0), right: register(0), width: 1, to: null },
    { operator: "multiply", left: register(1), right: number(0x64n), width: 4, to: 0 },
    { operator: "shiftLeft", left: register(0), right: number(5n), width: 8, to: 0 },
    { operator: "subtract", left: number(0n), right: register(2), width: 4, to: 2 },
    { operator: "add", left: { kind: "memory" }, right: number(-1n), width: 4, to: null },
    { operator: "add", left: register(7), right: register(6), width: 4, to: 0 },
  ]);
  // cmp ah, 1; shl eax, cl; lea eax, [rdi+rsi+1]; imul ecx: gander cannot follow a side, or there are three values
  expect(load("80fc01 d3e0 8d443701 f7e9").block(0).map(({ arithmetic }) => arithmetic)).toEqual(Array(4).fill(null));
});

test("an instruction says which registers it needs", () => {
  // mov [rdi+rcx*8], esi; add eax, edx; xor eax, eax; sub edx, edx; nop [rax+rax]; xor eax, ecx; xor al, al
  expect(load("8934cf 01d0 31c0 29d2 0f1f0400 31c8 30c0").block(0).map(({ reads }) => reads)).toEqual([0b1100_0010, 0b101, 0, 0, 0, 0b11, 1]);
});

test("each instruction that changes memory says so", () => {
  const writes = (hex: string) => load(hex).block(0).map(({ writesMemory }) => writesMemory);
  // movups [rdi], xmm0; vmovups [rdi], zmm5; movq [rdi], xmm0; lock cmpxchg [rdi], ecx; sete [rdi]; fstp qword [rdi]; stmxcsr [rdi]
  expect(writes("0f1107 62f17c48112f 660fd607 f00fb10f 0f9407 dd1f 0fae1f")).toEqual(Array(7).fill(true));
  // movups xmm0, [rdi]; cmp [rdi], ecx; test [rdi], ecx; bt [rdi], ecx; nop [rdi], eax; div dword [rdi]; fld qword [rdi]; ldmxcsr [rdi]
  expect(writes("0f1007 390f 850f 0fa30f 0f1f07 f737 dd07 0fae17")).toEqual(Array(8).fill(false));
});

test("an instruction whose operand is not the place that it uses says none", () => {
  // bts [rdi], rsi; bts qword [rdi], 3; vpscatterdd [rdi+zmm1*4]{k1}, zmm0
  expect(load("480fab37 480fba2f03 62f27d49a0048f").block(0).map(({ access }) => access?.width ?? null)).toEqual([null, 8, null]);
});

test("a number that is added to a small register keeps its sign", () => {
  // add edi, -5; add al, 0xfb; lea eax, [rdi-5]; dec edi; inc rdi; add r12d, 0x80
  expect(load("83c7fb 04fb 8d47fb ffcf 48ffc7 4181c480000000").block(0).map(({ operation }) => operation)).toEqual([
    { kind: "addSmall", to: 7, from: 7, number: -5n }, { kind: "addSmall", to: 0, from: 0, number: -5n }, { kind: "addSmall", to: 0, from: 7, number: -5n },
    { kind: "addSmall", to: 7, from: 7, number: -1n }, { kind: "addNumber", register: 7, number: 1n, isSubtraction: false }, { kind: "addSmall", to: 12, from: 12, number: 0x80n },
  ]);
  // lea eax, [rdi+rsi-5]; lea eax, [rip+1]; add dword [rdi], 5; inc dword [rdi]; inc ah
  expect(load("8d4437fb 8d0501000000 830705 ff07 fec4").block(0).map(({ operation }) => operation.kind)).toEqual(Array(5).fill("other"));
});

test("the instructions that move the stack and use memory say how", () => {
  // push rbx; sub rsp, 0x18; mov [rsp+8], edi; cmp byte [rbx+rcx*2-1], 3; lea rax, [rbx+8]; pop rbx; leave
  const code = load("53 4883ec18 897c2408 807c4bff03 488d4308 5b c9");
  expect(code.block(0).slice(0, 7).map(({ operation, access }) => [operation, access])).toEqual([
    [{ kind: "push", from: 3, number: null }, null],
    [{ kind: "addNumber", register: 4, number: -0x18n, isSubtraction: true }, null],
    [{ kind: "store", at: { base: 4, index: null, scale: 1, displacement: 8n }, from: 7, number: null, width: 4 }, { base: 4, index: null, scale: 1, displacement: 8n, width: 4 }],
    [{ kind: "compareMemory", operand: { base: 3, index: 1, scale: 2, displacement: -1n }, with: 3n, width: 1 }, { base: 3, index: 1, scale: 2, displacement: -1n, width: 1 }],
    [{ kind: "address", to: 0, of: { base: 3, index: null, scale: 1, displacement: 8n } }, null],
    [{ kind: "pop", register: 3 }, null],
    [{ kind: "leave" }, null],
  ]);
});

test("an instruction that always gives the same number stores it", () => {
  // and dword [rsp+0x20], 0; or qword [rsp+0x28], -1; and dword [rsp+0x20], 1; or dword [rsp+0x20], 0
  const at = (displacement: bigint) => ({ base: 4, index: null, scale: 1, displacement });
  expect(load("8364242000 48834c2428ff 8364242001 834c242000").block(0).map(({ operation }) => operation)).toEqual([
    { kind: "store", at: at(0x20n), from: null, number: 0n, width: 4 }, { kind: "store", at: at(0x28n), from: null, number: -1n, width: 8 }, { kind: "other" }, { kind: "other" },
  ]);
});

test("a push says which number it has", () => {
  // push 0x402010; push -1; push qword [rax]; push qword fs:[0x28]
  expect(load("6810204000 6aff ff30 64ff342528000000").block(0).map(({ operation }) => operation)).toEqual([0x402010n, -1n, null, null].map((number) => ({ kind: "push", from: null, number })));
});

test("a long block continues where the last part ended", () => {
  const code = load(`${"90".repeat(300)}c3`);
  const first = code.block(0);
  const last = first.at(-1)!;
  expect(last.flow).toEqual({ kind: "next" });
  expect(first.length + code.block(last.offset + last.size).length).toBe(301);
});

test("the instructions that join the parts of a text say which numbers they use", () => {
  // movabs rax, "SQLite f"; xor rax, [rdi]; xor ecx, 0x41; or rax, rcx; sete al; xor rax, rcx; or eax, 0x20; cmp [rdi+7], rax; cmp eax, ecx; mov word [rdi], 0x4b4f; jne +0
  const code = load("48b853514c6974652066 483307 83f141 4809c8 0f94c0 4831c8 83c820 48394707 39c8 66c7074f4b 7500");
  const at = (displacement: bigint) => ({ base: 7, index: null, scale: 1, displacement });
  expect(code.block(0).slice(0, 11).map(({ operation, asksEqual }) => (asksEqual ? "asks" : operation))).toEqual([
    { kind: "address", to: 0, of: { base: null, index: null, scale: 0, displacement: 0x66206574694c5153n } },
    { kind: "xorMemory", register: 0, operand: at(0n), width: 8 },
    { kind: "xorNumber", register: 1, with: 0x41n },
    { kind: "orRegister", register: 0, from: 1 },
    "asks",
    { kind: "xorRegister", register: 0, from: 1 },
    { kind: "orNumber", register: 0, with: 0x20n },
    { kind: "compareWithMemory", register: 0, operand: at(7n), width: 8 },
    { kind: "compareRegisters", register: 0, from: 1 },
    { kind: "store", at: at(0n), from: null, number: 0x4b4fn, width: 2 },
    "asks",
  ]);
  expect(code.block(0)[10]!.flow).toMatchObject({ condition: "notEqual" });
});

test("a call says which register has the address, and a shift multiplies", () => {
  // call r12; call qword [rbx+8]; shl rax, 4; imul rcx, rdx, 0x38; shl eax, 1; shl rax, cl
  expect(load("41ffd4 ff5308 48c1e004 486bca38 d1e0 48d3e0").block(0).map(({ operation }) => operation)).toEqual([
    { kind: "jumpToRegister", register: 12 }, { kind: "jumpToMemory", from: { base: 3, index: null, scale: 1, displacement: 8n } },
    { kind: "multiply", to: 0, from: 0, by: 16n }, { kind: "multiply", to: 1, from: 2, by: 0x38n }, { kind: "multiply", to: 0, from: 0, by: 2n }, { kind: "other" },
  ]);
});
