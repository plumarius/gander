import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { analyzeImage, type OpenImage } from "../openImage.ts";
import { readLibc } from "../signatures/libc.ts";
import { conditionText } from "./conditions.ts";
import { describeValues } from "./describeValues.ts";

const decoder = await openDecoder();
const libc = await readLibc();

async function open(name: string): Promise<OpenImage> {
  const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf", name)).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return analyzeImage(decoder, loaded.image, await readDebugInfo(loaded.image, bytes), bytes, { libraryTypes: libc });
}

// Built from conditions.s and network.c.
const made = await open("conditions.so");
const network = await open("network.so");

// Both from stack.c.
const byClang = await open("stack-clang.so");
const byGcc = await open("stack-gcc.so");

const inOrder = <Value>(found: ReadonlyMap<bigint, Value>) => [...found].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, value]) => value);

function valuesOf(open: OpenImage, name: string) {
  const entry = open.functions.at(open.names.find(name)[0]!)!;
  if (entry.kind !== "code") throw new Error(`${name} has no code`);
  const values = describeValues(open, entry);
  return { conditions: inOrder(values.conditions).map(conditionText), calls: inOrder(values.arguments).map((texts) => texts.join(", ")) };
}

test("a jump says what it asks, and if the comparison has a sign", () => {
  expect(valuesOf(made, "signs").conditions).toEqual([
    "arg1 == -1", "arg2 < arg3 signed", "arg2 >= arg3 unsigned", "u8[arg1 + arg4*2 + 1] > 0x2f '/' unsigned", "arg5 <= 0", "(u8(arg2) & 4) != 0",
  ]);
});

test("a jump after an operation asks about its result, and one after a call says nothing", () => {
  // `jb` after `dec` uses the carry of an older instruction, and the call can leave any flags.
  expect(valuesOf(made, "results").conditions).toEqual(["arg1 - arg2 != 0", "arg1 < arg2 unsigned", "arg2 == arg3", "i32[arg4] < 0"]);
});

test("a value from before a write has its register, because the place has another one now", () => {
  // Both sides would be `i32[arg1 + 8]`, and then `u8[arg1]`.
  expect(valuesOf(made, "changed").conditions).toEqual(["eax >= i32[arg1 + 8] signed", "u8(ecx) != u8(edx)", "0 == 0"]);
  expect(valuesOf(made, "difference").conditions).toEqual(["eax == 0"]);
});

test("a function with `...` also gets the arguments that its caller did not touch, before the ones it prepares", () => {
  expect(valuesOf(made, "fails").calls).toEqual(["arg1, &text, ..."]);
});

test("the text says how many bytes a value has", () => {
  // The last one is the result of the system call, which is not the 0x3c that was in the register before it.
  expect(valuesOf(made, "widths").conditions).toEqual(["u32(u8[arg1]*0x20 - 3) == arg2", "i8[arg1 + 1] == 7", "u32(r8d) == arg3", "rax == 0x3c"]);
});

test("what is on the stack only counts while nothing else can have written it", () => {
  expect(valuesOf(made, "moves").conditions).toEqual(["u8[var_10] == 0"]); // and not u8[arg1], which is only true the first time
});

test("the sign of a value is the one of the bytes that the code uses, also after more copies", () => {
  // The last one keeps the upper bytes of the third argument, so it is not 0.
  expect(valuesOf(made, "extended").conditions).toEqual(["i8[arg1] < 0", "i8[arg1] == -1", "u8(arg2) == 0xff", "i8(arg2) == 5", "eax == 0x1200"]);
});

test("a format of scanf asks for pointers, and `%*d` for nothing", () => {
  // `either` goes on after `je nothing`, and `sbb eax, eax` does not need eax.
  expect(valuesOf(made, "formats").calls).toEqual(['arg1, "%*d %f %[^,]", arg1 + 8, arg1 + 0x10', "arg1, 2, 3"]);
});

test("two jumps can use one comparison, and a place where several paths meet has none", () => {
  expect(valuesOf(made, "twice").conditions).toEqual(["arg1 > 0xa unsigned", "arg1 == 0xa", "edi != 0"]);
});

test("a call to a function without a signature has the registers that its code reads", () => {
  // `first` only gives its first argument to `second`. `logs` has `...`, and the code before the call prepares two arguments.
  expect(valuesOf(made, "calls").calls).toEqual(["arg1, arg1 + arg2*4", "first()@15bc, 0x20", "&var_10", "&text, 1, ...", "arg1"]);
});

test("a call to a function with a signature uses the names of the variables", () => {
  const { conditions, calls } = valuesOf(network, "dial");
  expect(calls).toEqual([
    "host, port, &hints, &list", "addrinfo->ai_family, addrinfo->ai_socktype, addrinfo->ai_protocol", "socket(), addrinfo->ai_addr, addrinfo->ai_addrlen", "socket()", "rdi",
  ]);
  expect(conditions).toEqual(["getaddrinfo() != 0", "list != 0", "addrinfo->ai_next == 0", "socket() < 0", "connect() == 0"]);
});

test("the arguments on the stack are in the usual order when the debug information only says that they are there", () => {
  // Clang took an argument of the second function away, so nothing says where the ones after it are.
  expect(valuesOf(byClang, "gives").calls).toEqual(["1, 2, 3, 4, 5, 6, number, pair->second", "number, ?, ?, ?, ?, ?, ?, ?, ?"]);
});

test("an argument that `pop` takes away does not get the name of a variable that has its place in another path", () => {
  expect(valuesOf(byGcc, "either").calls).toEqual(["8, 1, 0, pair->second, 5, 5, number, 0x3f", "7, 1, 0, 1, 7, 9, pair->second, 7"]);
});
