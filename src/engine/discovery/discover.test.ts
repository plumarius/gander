import { expect, test } from "bun:test";
import type { Image } from "../../loaders/index.ts";
import { address } from "../../shared/index.ts";
import { at, discover } from "./testDiscover.ts";

const code = { kind: "code", parts: [], otherEntries: [], guarded: [], calls: [], switches: [], computedJumps: [], invalid: [] } as const;

test("a function follows both sides of a condition, and leaves out what nothing reaches", () => {
  // 0: je 4; 2: jmp 6; 4: ret; 5: int3; 6: ret
  expect(discover("7402 eb02 c3 cc c3")).toEqual([{ ...code, address: at(0), ranges: [{ address: at(0), size: 5 }, { address: at(6), size: 1 }] }]);
});

test("a function ends where a later call shows that another one starts", () => {
  // 0: call 7; 5: nop; 6: nop; 7: ret. The first walk runs into 7 before it knows that it is a function.
  expect(discover("e802000000 90 90 c3")).toEqual([
    { ...code, address: at(0), ranges: [{ address: at(0), size: 7 }], calls: [{ from: at(0), to: { kind: "function", address: at(7) } }] },
    { ...code, address: at(7), ranges: [{ address: at(7), size: 1 }] },
  ]);
});

test("jumps that the program computes and bytes that are not code are part of the result", () => {
  // 0: je 4; 2: jmp rax; 4: not an instruction
  expect(discover("7402 ffe0 06")).toEqual([{ ...code, address: at(0), ranges: [{ address: at(0), size: 4 }], computedJumps: [at(2)], invalid: [at(4)] }]);
});

test("the code after a call to an import continues only if the import returns", () => {
  // 0: call 7; 5: ret; 6: int3; 7: endbr64; 11: jmp [slot]
  const callStub = (name: string) => discover("e802000000 c3 cc f30f1efa ff25ef000000", { imports: [
    { name, sourceName: name, kind: "function", optional: false, from: { kind: "any" }, slots: [at(0x100)] },
  ] });
  const [caller, stub] = callStub("puts");
  expect(stub).toMatchObject({ kind: "stub", address: at(7), size: 10, to: { kind: "import", import: { name: "puts" } } });
  expect(caller).toMatchObject({ ranges: [{ address: at(0), size: 6 }], calls: [{ from: at(0), to: { kind: "import", import: { name: "puts" } } }] });
  expect(callStub("exit")[0]).toMatchObject({ ranges: [{ address: at(0), size: 5 }] });
});

test("the code after a call to a function that never returns is not part of the caller", () => {
  // 0: call 16; 5: call 14; 10: nop; 11: ret; 12: int3; 13: int3; 14: jmp 17; 16: ret; 17: ud2
  const code = "e80b000000 e804000000 90 c3 cccc eb01 c3";
  const functionHints = [at(0), at(17)].map((address) => ({ address, origin: "entry" }) as const);
  const starts = (hex: string) => discover(hex, { functionHints }).map((found) => found.kind === "code" && found.ranges);
  const others = [[{ address: at(14), size: 2 }], [{ address: at(16), size: 1 }]];
  expect(starts(`${code} 0f0b`)).toEqual([[{ address: at(0), size: 10 }], ...others, [{ address: at(17), size: 2 }]]);
  expect(starts(`${code} c3`)).toEqual([[{ address: at(0), size: 12 }], ...others, [{ address: at(17), size: 1 }]]);
});

test("a function never returns when all its paths end, and gander knows how", () => {
  // 0: call 8; 5: nop; 6: ret; 7: int3; 8: the function. `next`: where another one starts.
  const isEndless = (hex: string, next?: number) => {
    const functionHints = [at(0), ...(next ? [at(next)] : [])].map((address) => ({ address, origin: "entry" }) as const);
    const [caller] = discover(`e803000000 90 c3 cc ${hex}`, { functionHints });
    return caller!.kind === "code" && caller!.ranges[0]!.size === 5;
  };
  expect([isEndless("0f0b"), isEndless("ebfe")]).toEqual([true, true]); // ud2; a loop
  // A jump that the program computes, bytes that are not code, one that goes on in the next function, and one where the code ends.
  expect([isEndless("ffe0"), isEndless("06"), isEndless("90 0f0b", 9), isEndless("90")]).toEqual([false, false, false, false]);
  // mov rsp, [rdi + 0x38]; ud2. It changes the stack, so what runs next can come back to the caller.
  expect(isEndless("488b6738 0f0b")).toBeFalse();
});

test("the name of a function in the file can say that it never returns", () => {
  // 0: call 8; 5: nop; 6: ret; 7: int3; 8: ret, as when gander does not understand how the function ends
  const isEndless = (name: string, binding: "local" | "global" = "local") => {
    const symbols = [{ name, sourceName: name, address: at(8), size: 1n, kind: "function", binding, isHidden: false, table: "static", version: null }] as const;
    const [caller] = discover("e803000000 90 c3 cc c3", { symbols });
    return caller!.kind === "code" && caller!.ranges[0]!.size === 5;
  };
  const panics = ["_ZN4core9panicking9panic_fmt17hf259f41ec60fbff3E", "_RNvNtCsiWvZ1Q_4core9panicking9panic_fmt", "_ZN4core6option13unwrap_failed17h62317944fa5dc382E", "_ZN4core5slice5index16slice_index_fail17he9416abe5796cca2E"];
  expect(["_Unwind_Resume", "runtime.throw", "runtime.abort.abi0", ...panics].filter((name) => !isEndless(name))).toEqual([]);
  expect(["_ZN3std9panicking11panic_count17is_zero_slow_path17h93d4206a805079bdE", "runtime.throwinit", "main.throw", "err", "exit"].filter((name) => isEndless(name))).toEqual([]);
  expect([isEndless("exit", "global"), isEndless("err", "global")]).toEqual([true, false]);
});

test("a call through a stub or a slot can also go to a function that never returns", () => {
  // 0: call 48; 5: jmp 56; 32: call [0x2000]; 38: jmp 56; 48: jmp [0x2000]; 54: ud2; 56: not an instruction, which nothing gets to.
  const found = discover(`e82b000000 eb31 ${"cc".repeat(25)} ff15da0f0000 eb10 ${"cc".repeat(8)} ff25ca0f0000 0f0b 06`, {
    functionHints: [at(0), at(32)].map((address) => ({ address, origin: "entry" })), pointers: [{ at: address(0x2000n), to: at(54), slot: true }],
  }, new BigUint64Array(1));
  expect(found).toMatchObject([{ ranges: [{ size: 5 }] }, { ranges: [{ size: 6 }] }, { kind: "stub" }, { ranges: [{ size: 2 }] }]);
});

test("a jump can go inside a function that only a call shows", () => {
  // 0: call 10; 5: jmp 11; 7: ret; 8: int3; 9: int3; 10: nop; 11: ret
  const functionHints = [at(0), at(7)].map((address) => ({ address, origin: "entry" }) as const);
  expect(discover("e805000000 eb04 c3 cccc 90 c3", { functionHints }).map(({ address }) => address)).toEqual([at(0), at(7), at(10)]);
});

test("a part of a function that is far from it can jump back to its middle", () => {
  const functionHints = [at(0), at(4)].map((address) => ({ address, origin: "entry" }) as const);
  const ranges = (hex: string) => discover(hex, { functionHints }).map((found) => found.kind === "code" && found.ranges);
  const others = [[{ address: at(4), size: 1 }], [{ address: at(8), size: 2 }]];
  // 0: je 8; 2: nop; 3: ret; 4: ret; 5: int3...; 8: jmp 3
  expect(ranges("7406 90 c3 c3 cccccc ebf9")).toEqual([[{ address: at(0), size: 4 }], ...others]);
  // 0: jmp 8; 2: int3; 3: ret; 4: ret; 5: int3...; 8: jmp 3. Only the other part leads to 3.
  expect(ranges("eb06 cc c3 c3 cccccc ebf9")).toEqual([[{ address: at(0), size: 2 }, { address: at(3), size: 1 }], ...others]);
});

test("a jump to code that another function has goes to a new one only when it looks like the start of a function", () => {
  // 0: jmp 16 or 17; 2: jmp 16 or 17; 4: int3...; 16: int3 or ret; 17: ret
  const functionHints = [at(0), at(2)].map((address) => ({ address, origin: "entry" }) as const);
  const starts = (hex: string) => discover(hex, { functionHints }).map(({ address }) => address);
  expect(starts(`eb0e eb0c ${"cc".repeat(12)} c3`)).toEqual([at(0), at(2), at(16)]);
  expect(starts(`eb0f eb0d ${"cc".repeat(13)} c3`)).toEqual([at(0), at(2)]);
});

test("code reaches a function of the image through a slot, but another pointer can change", () => {
  // 0: call 12; 5: call [0x2000]; 11: ret; 12: jmp [0x2000]; 18: ret
  const callsWith = (slot: boolean) => discover("e807000000 ff15f50f0000 c3 ff25ee0f0000 c3", { pointers: [{ at: address(0x2000n), to: at(18), slot }] });
  const target = { kind: "function", address: at(18) } as const;
  expect(callsWith(true)).toMatchObject([{ calls: [{ from: at(0), to: target }, { from: at(5), to: target }] }, { kind: "stub", address: at(12), size: 6, to: target }, { address: at(18) }]);
  expect(callsWith(false)).toMatchObject([{ calls: [{ to: { kind: "function", address: at(12) } }, { to: { kind: "computed" } }] }, { kind: "code", address: at(12) }, { address: at(18) }]);
});

test("a switch with a table of addresses has one case for each value that passes the check", () => {
  // 0: cmp edi, 2; 3: jae 14; 5: mov eax, edi; 7: jmp [rax*8 + 0x2000]; 14: ret; 15: ret; 16: ret
  const [entry] = discover("83ff02 7309 89f8 ff24c500200000 c3 c3 c3", {}, BigUint64Array.of(at(15), at(16), at(14)));
  expect(entry).toEqual({
    ...code, address: at(0), ranges: [{ address: at(0), size: 17 }],
    switches: [{ from: at(7), table: address(0x2000n), targets: [at(15), at(16)], first: 0n, otherwise: at(14), size: "checked" }],
  });
});

test.each([
  // 0: sub edi, 5; 3: cmp edi, 2; 6: jae 17; 8: mov eax, edi; 10: jmp [rax*8 + 0x2000]
  ["the code subtracts it", "83ef05 83ff02 7309 89f8 ff24c500200000 c3 c3 c3", 5n],
  // 0: add edi, 3; the rest is the same
  ["the code adds to it", "83c703 83ff02 7309 89f8 ff24c500200000 c3 c3 c3", -3n],
  // 0: nop; 3: cmp edi, 2; 6: jb 9; 8: ret; 9: nop; 10: jmp [rdi*8 + 0x2000]. The other values do not jump.
  ["the jump is to the table", "0f1f00 83ff02 7201 c3 90 ff24fd00200000 c3 c3 c3", 0n],
  // 0: lea eax, [rdi + 0x30]; 3: cmp al, 2; 5: jae 17; 7: movzx eax, al; 10: jmp [rax*8 + 0x2000]
  ["a byte has no sign", "8d4730 3c02 730a 0fb6c0 ff24c500200000 c3 c3 c3", 0xd0n],
  // 0: lea eax, [rdi + 1]; the rest is the same
  ["a byte that has values on both sides of 0 has a sign", "8d4701 3c02 730a 0fb6c0 ff24c500200000 c3 c3 c3", -1n],
])("a switch knows its first value and where the others go: %s", (_, bytes, first) => {
  const [entry] = discover(bytes, {}, BigUint64Array.of(at(18), at(19)));
  expect(entry).toMatchObject({ switches: [{ first, otherwise: first === 0n ? at(8) : at(17), targets: [at(18), at(19)] }] });
});

test.each([
  // 0: mov [rsp - 8], edi; 4: cmp edi, 2; 7: jae 25; 9: movups [rsp - 0x18], xmm0; 14: mov eax, [rsp - 8]; 18: jmp [rax*8 + 0x2000]
  ["next to it", "0f114424e8", "checked"],
  // 9: movups [rsp - 0x10], xmm0
  ["over it", "0f114424f0", "inferred"],
] as const)("a value on the stack is the same after a large write only when it does not touch it: %s", (_, write, size) => {
  const [entry] = discover(`897c24f8 83ff02 7310 ${write} 8b4424f8 ff24c500200000 c3 c3 c3`, {}, BigUint64Array.of(at(26), at(27)));
  expect(entry).toMatchObject({ switches: [{ targets: [at(26), at(27)], size }] });
});

test("a table without a check ends where the code points to other data", () => {
  // 0: mov eax, [0x2010]; 7: jmp [rdi*8 + 0x2000]; 14: ret; 15: ret
  const [entry] = discover("8b042510200000 ff24fd00200000 c3 c3", {}, BigUint64Array.of(at(14), at(15), at(14)));
  expect(entry).toMatchObject({ switches: [{ targets: [at(14), at(15)], size: "inferred" }], computedJumps: [] });
});

test("a table without a check ends where the table of another switch starts", () => {
  // 0: test esi, esi; 2: je 11; 4: jmp [rdi*8 + 0x2000]; 11: cmp edi, 2; 14: jae 25; 16: mov eax, edi; 18: jmp [rax*8 + 0x2010]; 25: ret; 26: ret; 27: ret
  const [entry] = discover("85f6 7407 ff24fd00200000 83ff02 7309 89f8 ff24c510200000 c3 c3 c3", {}, BigUint64Array.of(at(26), at(27), at(27), at(26)));
  const switches = entry?.kind === "code" ? entry.switches.map(({ from, targets }) => ({ from, targets })) : [];
  expect(switches.sort((a, b) => Number(a.from - b.from))).toEqual([{ from: at(4), targets: [at(26), at(27)] }, { from: at(18), targets: [at(27), at(26)] }]);
});

test("a case of a table without a check can be in code that is far from the function", () => {
  // 0: mov eax, [0x2020]; 7: jmp [rdi*8 + 0x2000]; 14: ret; 15: ret; 16: ret, another function; 17: ret; 18 is not code
  const hex = "8b042520200000 ff24fd00200000 c3 c3 c3 c3 06";
  const functionHints = [at(0), at(16)].map((address) => ({ address, origin: "entry" }) as const);
  const first = (...table: number[]) => discover(hex, { functionHints }, BigUint64Array.of(...table.map(at), 0n))[0];
  // The last entry is after the cases of the function, so it can belong to something else.
  expect(first(17, 14, 15, 17)).toMatchObject({ switches: [{ targets: [at(17), at(14), at(15)] }], computedJumps: [] });
  expect(first(18, 14, 15, 17)).toMatchObject({ switches: [], computedJumps: [at(7)] });
});

test("a table of distances without a check ends at the first one that leaves the function", () => {
  // 0: mov eax, [0x2010]; 7: lea rdx, [0x2000]; 14: movsxd rax, [rdx + rdi*4]; 18: add rax, rdx; 21: jmp rax; 23: ret; 24: ret; 25: ret, another function
  const hex = "8b042510200000 488d15f20f0000 486304ba 4801d0 ffe0 c3 c3 c3";
  const functionHints = [at(0), at(25)].map((address) => ({ address, origin: "entry" }) as const);
  const distances = Int32Array.of(...[23, 24, 25, 23].map((offset) => Number(at(offset)) - 0x2000), 0, 0);
  const [entry] = discover(hex, { functionHints }, new BigUint64Array(distances.buffer));
  expect(entry).toMatchObject({ switches: [{ targets: [at(23), at(24)] }], computedJumps: [] });
});

test("a jump into the middle of a function that the file describes does not start a new one", () => {
  // 0: jmp 5; 2: int3; 3: ret; 4: int3; 5: ret. The function at 3 has three bytes.
  const functionHints = [0, 3].map((offset) => ({ address: at(offset), origin: "symbol" as const }));
  const found = discover("eb03 cc c3 cc c3", { functionHints, codeExtents: [{ start: at(3), size: 3n }] });
  expect(found).toMatchObject([{ address: at(0), calls: [{ to: { kind: "insideFunction", address: at(5), function: at(3) } }] }, { address: at(3) }]);
  expect(discover("eb03 cc c3 cc c3", { functionHints }).map(({ address }) => address)).toEqual([at(0), at(3), at(5)]);
});

test("a stub whose function is chosen when the program starts goes to the one that chooses", () => {
  // 0: call 8; 5: ret; 8: jmp [0x2000]; 14: ret
  const found = discover("e803000000 c3 cccc ff25f20f0000 c3", { choices: [{ slot: address(0x2000n), resolver: at(14) }] }, new BigUint64Array(1));
  expect(found).toMatchObject([{ calls: [{ to: { kind: "function", address: at(14) } }] }, { kind: "stub", to: { kind: "function", address: at(14) } }, { address: at(14) }]);
});

test("a jump to a stub finds it, also when the file describes all the stubs as one function", () => {
  // 0: jmp 8; 2: jmp [0x2000]; 8: jmp [0x2008]
  const imports: Image["imports"] = [{ name: "puts", sourceName: "puts", kind: "function", optional: false, from: { kind: "any" }, slots: [address(0x2008n)] }];
  const functionHints = [0, 2].map((offset) => ({ address: at(offset), origin: "unwindTable" as const }));
  const found = discover("eb06 ff25f80f0000 ff25fa0f0000", { imports, functionHints, codeExtents: [{ start: at(2), size: 12n }] });
  expect(found).toMatchObject([{ address: at(0), calls: [{ to: { kind: "import" } }] }, { address: at(2) }, { kind: "stub", address: at(8) }]);
});

test("a pointer leads to a function, unless other code already reaches the place or it is data", () => {
  // 0: jmp 3; 2: int3; 3: ret; 4: ret
  const pointers = [3, 4].map((to) => ({ at: address(0x2000n), to: at(to), slot: false }));
  expect(discover("eb01 cc c3 c3", { pointers }).map(({ address }) => address)).toEqual([at(0), at(4)]);
  const sections = [{ name: ".text", address: at(0), size: 4n, offset: null, hasCode: true }];
  expect(discover("eb01 cc c3 c3", { pointers, sections }).map(({ address }) => address)).toEqual([at(0)]);
});

test("a function is found when the code computes its address", () => {
  // 0: lea rdi, [rip + 1]; 7: ret; 8: ret
  expect(discover("488d3d01000000 c3 c3").map(({ address }) => address)).toEqual([at(0), at(8)]);
});

test("main is the first argument of __libc_start_main, at any address", () => {
  // 0: mov rdi, 0x100f; 7: call [0x2000]; 13: int3; 14: int3; 15: ret
  const found = (name: string) => discover("48c7c70f100000 ff15f30f0000 cc cc c3", {
    fixedAddress: true, imports: [{ name, sourceName: name, kind: "function", optional: false, from: { kind: "any" }, slots: [address(0x2000n)] }],
  }, new BigUint64Array(1)).map(({ address }) => address);
  expect(found("__libc_start_main")).toEqual([at(0), at(15)]);
  expect(found("puts")).toEqual([at(0)]); // the number can be anything
  // 0: mov rdi, [0x2008]; 7: call [0x2000]; 13: int3; 14: int3; 15: ret
  expect(discover("488b3d01100000 ff15f30f0000 cc cc c3", {
    imports: [{ name: "__libc_start_main", sourceName: "__libc_start_main", kind: "function", optional: false, from: { kind: "any" }, slots: [address(0x2000n)] }],
    pointers: [{ at: address(0x2008n), to: at(15), slot: true }],
  }, new BigUint64Array(2)).map(({ address }) => address)).toEqual([at(0), at(15)]);
});

test("main is found in a static program, by what the start of the program does with rdx and rsp", () => {
  const mainIn = (hex: string) => {
    const starts = discover(hex, { fixedAddress: true, functionHints: [{ address: at(0), origin: "entry" }] }).map(({ address }) => address);
    return starts.filter((start) => start === at(41));
  };
  // glibc. 0: mov r9, rdx; 3: pop rsi; 4: mov rdx, rsp; 7: mov rdi, 0x1029; 14: call 32; 19: hlt; 32: ret; 41: ret
  const glibc = (first: string) => `${first} 5e 4889e2 48c7c729100000 e80d000000 f4 ${"cc".repeat(12)} c3 ${"cc".repeat(8)} c3`;
  expect(mainIn(glibc("4989d1"))).toEqual([at(41)]);
  expect(mainIn(glibc("4989c1"))).toEqual([]); // mov r9, rax
  // The same, but the function at 32 is nine nops, so it seems to go on into main.
  expect(mainIn(glibc("4989d1").replace(/c3 (?:cc){8} c3$/, `${"90".repeat(9)} c3`))).toEqual([at(41)]);
  // uClibc. 0: mov r9, rdx; 3: mov rdi, 0x1011; 10: call [0x2000]; 16: int3; 17: ret
  expect(discover("4989d1 48c7c711100000 ff15f00f0000 cc c3", {
    fixedAddress: true, imports: [{ name: "__uClibc_main", sourceName: "__uClibc_main", kind: "function", optional: false, from: { kind: "any" }, slots: [address(0x2000n)] }],
  }, new BigUint64Array(1)).map(({ address }) => address)).toEqual([at(0), at(17)]);
  // musl. 0: mov rdi, rsp; 3: call 8; 8: mov esi, [rdi]; 10: lea rdx, [rdi + 8]; 14: mov rdi, 0x1029; 21: jmp 32; 32: ret; 41: ret
  const musl = (count: string) => `4889e7 e800000000 ${count} 488d5708 48c7c729100000 eb09 ${"cc".repeat(9)} c3 ${"cc".repeat(8)} c3`;
  expect(mainIn(musl("8b37"))).toEqual([at(41)]);
  expect(mainIn(musl("8b33"))).toEqual([]); // mov esi, [rbx]
});

test("a stub that nothing uses is found by the rest of its table, and the last jump of a function is not one", () => {
  const imports = ["puts", "exit"].map((name, i) => ({ name, sourceName: name, kind: "function" as const, optional: false, from: { kind: "any" as const }, slots: [address(0x2010n + 8n * BigInt(i))] }));
  // 0: ret; 16: push [0x2000]; jmp [0x2008]; 32: jmp [0x2010]; push 0; jmp 16; 48: jmp [0x2018]; push 1; jmp 16
  const table = `c3 ${"06".repeat(15)} ff35ea0f0000 ff25ec0f0000 0f1f4000 ff25ea0f0000 6800000000 e9e0ffffff ff25e20f0000 6801000000 e9d0ffffff`;
  expect(discover(table, { imports }, new BigUint64Array(4)).map(({ address, kind }) => [address, kind])).toEqual([[at(0), "code"], [at(32), "stub"], [at(48), "stub"]]);
  // 0: ret; 16: jmp [0x2010]; 22: ret
  expect(discover(`c3 ${"06".repeat(15)} ff25fa0f0000 c3`, { imports }, new BigUint64Array(4)).map(({ address }) => address)).toEqual([at(0)]);
});

test("a jump to a register goes to the address that the function put there", () => {
  // 0: mov eax, 0x1009; 5: jmp rax; 7: int3; 8: int3; 9: ret
  expect(discover("b809100000 ffe0 cc cc c3")).toMatchObject([{ ranges: [{ address: at(0), size: 7 }, { address: at(9), size: 1 }], computedJumps: [] }]);
});

test("in an image that never moves, a number can be the address of a function", () => {
  // 0: mov edi, 0x1010; 5: ret; 63: ret. At 16, 32, 40, 48 and 64 there are bytes that are not code, so nothing else finds them.
  const hex = `bf10100000 c3 ${"cc".repeat(10)} 06 ${"cc".repeat(15)} 06 ${"cc".repeat(7)} 06 ${"cc".repeat(7)} 06 ${"cc".repeat(14)} c3 06`;
  // 40 is not aligned, and 64 has no padding before it. The slot of the import is not a pointer.
  const data = BigUint64Array.of(at(32), at(40), at(48), at(64));
  const imports: Image["imports"] = [{ name: "puts", sourceName: "puts", kind: "function", optional: false, from: { kind: "any" }, slots: [address(0x2010n)] }];
  expect(discover(hex, { fixedAddress: true, imports }, data).map(({ address }) => address)).toEqual([at(0), at(16), at(32)]);
  expect(discover(hex, { imports }, data).map(({ address }) => address)).toEqual([at(0)]);
});

test("a stub that only a pointer uses is a function, also without padding before it", () => {
  // 0: ret; 1 to 15 are not code; 16: jmp [0x2008]; 22: jmp [0x2010], which is no import, so it is a function
  const imports: Image["imports"] = [{ name: "puts", sourceName: "puts", kind: "function", optional: false, from: { kind: "any" }, slots: [address(0x2008n)] }];
  const found = discover(`c3 ${"06".repeat(15)} ff25f20f0000 ff25f40f0000`, { fixedAddress: true, imports }, BigUint64Array.of(at(16), 0n, at(22)));
  expect(found.map(({ address, kind }) => [address, kind])).toEqual([[at(0), "code"], [at(16), "stub"], [at(22), "code"]]);
});

test("the slot of a function that another one chooses is not a pointer before the system writes it", () => {
  // 0: ret; 16: ret, which chooses; 32: jmp [0x2008], and a nop that the slot goes to first
  const choices: Image["choices"] = [{ slot: address(0x2008n), resolver: at(16) }];
  const functionHints: Image["functionHints"] = [{ address: at(0), origin: "entry" }, { address: at(16), origin: "resolver" }];
  const found = discover(`c3 ${"cc".repeat(15)} c3 ${"cc".repeat(15)} ff25e20f0000 6690 ff25da0f0000 6690`, { fixedAddress: true, choices, functionHints }, BigUint64Array.of(at(32), at(38)));
  expect(found.map(({ address, kind }) => [address, kind])).toEqual([[at(0), "code"], [at(16), "code"], [at(32), "stub"]]);
});

test("a file that lists what pointers can reach has data at the other places where they go, except code that goes to a function", () => {
  // 0: lea rax, [32]; 7: ret; 81: jmp 48. Nothing goes to 80. The slot of the import first goes to 16, which loads the library.
  const hex = `488d0519000000 c3 ${"cc".repeat(8)} ${`c3 ${"cc".repeat(15)}`.repeat(4)} c3 ebdd`;
  const pointers = [[0x2000n, 16], [0x2008n, 48], [0x2010n, 64], [0x2018n, 81]].map(([from, to]) => ({ at: address(BigInt(from!)), to: at(Number(to)), slot: false }));
  const imports: Image["imports"] = [{ name: "late", sourceName: "late", kind: "function", optional: false, from: { kind: "any" }, slots: [address(0x2000n)] }];
  const starts = (origin: "pointerCheck" | "symbol") =>
    discover(hex, { pointers, imports, functionHints: [{ address: at(0), origin: "entry" }, { address: at(48), origin }] }, new BigUint64Array(4)).map(({ address }) => address);
  expect(starts("pointerCheck")).toEqual([at(0), at(16), at(48), at(80), at(81)]);
  expect(starts("symbol")).toEqual([at(0), at(16), at(32), at(48), at(64), at(80), at(81)]);
});
