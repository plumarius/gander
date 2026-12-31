import { expect, test } from "bun:test";
import { address } from "../../shared/index.ts";
import { NO_CORRECTIONS } from "../corrections/corrections.ts";
import { at, discover } from "./testDiscover.ts";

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

test("an import never returns when only padding is between its call and the next function", () => {
  // 0: call 8; 5: nop; 6: ret; 7: int3; 8: the function, which another one follows. `call`: call [slot].
  const isEndless = (hex: string, { slot = 0x100, next = "c3", isInFile = true } = {}, returns: [number, boolean][] = []) => {
    const end = at(8 + hex.replaceAll(" ", "").length / 2);
    const functionHints = [at(0), end].map((address) => ({ address, origin: "entry" }) as const);
    const imports = [{ name: "fatal", sourceName: "fatal", kind: "function", optional: false, from: { kind: "any" }, slots: [at(slot)] }] as const;
    const corrections = { ...NO_CORRECTIONS, returns: new Map(returns.map(([place, does]) => [at(place), does])) };
    const [caller] = discover(`e803000000 90 c3 cc ${hex} ${next}`, { functionHints, imports, codeExtents: isInFile ? [{ start: end, size: 1n }] : [] }, undefined, corrections);
    return caller!.kind === "code" && caller!.ranges[0]!.size === 5;
  };
  const call = "ff15f2000000";
  expect([isEndless(call), isEndless(`${call} 90 0f1f00`)]).toEqual([true, true]);
  // xor eax, eax after the call; a call that nobody knows; the end of the code; a start that the file does not have.
  expect([isEndless(`${call} 31c0`), isEndless(call, { slot: 0x200 }), isEndless(call, { next: "" }), isEndless(call, { isInFile: false })]).toEqual([false, false, false, false]);
  // The user says that the import returns, or that the call at 8 does. 8 is also the function, so the call goes after a nop.
  expect([isEndless(call, {}, [[0x100, true]]), isEndless(`90 ff15f1000000`), isEndless(`90 ff15f1000000`, {}, [[9, true]])]).toEqual([false, true, false]);
  // 8: je 16; 10: call [slot]; 16: nop. The jump goes on in the next function without the call.
  expect(isEndless("7406 ff15f0000000 90")).toBeFalse();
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
