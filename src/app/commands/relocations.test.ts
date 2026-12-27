import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { analyzeImage } from "../../engine/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import type { Row, Rows } from "../output.ts";
import type { CodeCommand } from "./command.ts";
import { COMMANDS } from "./index.ts";

const decoder = await openDecoder();

async function open(name: string) {
  const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/elf", name)).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  const opened = analyzeImage(decoder, loaded.image, await readDebugInfo(loaded.image, loaded.bytes), loaded.bytes);
  return async (command: string, ...args: string[]): Promise<readonly Row[]> => {
    const answer = await (COMMANDS[command] as CodeCommand).run(opened, args, null as never, { output: null } as never) as Rows;
    return JSON.parse(JSON.stringify(answer.slice(0, 200)));
  };
}

const ask = await open("loader-writes.so");

test("the code is the one that the program has, and it says what the loader writes in it", async () => {
  expect((await ask("code", "give_target"))[0]).toMatchObject({
    bytes: "48b82013000000000000", instruction: "movabs rax, 0x1320", note: "the loader writes here: 0x1302 R_X86_64_RELATIVE target",
  });
  // The address of `outside` is in another library.
  expect((await ask("code", "take_outside"))[0]).toMatchObject({ instruction: "movabs rax, 0", note: "the loader writes here: 0x130d R_X86_64_64 outside (not in these bytes)" });
  expect((await ask("code", "target"))[0]).toMatchObject({ instruction: "mov eax, 1", note: null });
  // In the middle of an instruction, where there is no row of the listing. The bytes of the address are several instructions, and only the first one says it.
  const inside = (await ask("code", "0x1302")).filter(({ address }) => Number(address) < 0x130a);
  expect(inside.length).toBeGreaterThan(1);
  expect(inside.map(({ note }) => String(note).includes("0x1302 R_X86_64_RELATIVE"))).toEqual(inside.map((_, i) => i === 0));
});

test("the bytes say when the file has other ones", async () => {
  expect(await ask("bytes", "give_target")).toMatchObject([{ bytes: "48b82013000000000000c3", fileBytes: "48b80000000000000000c3", relocations: [{ address: "0x1302", inBytes: true }] }]);
  expect(await ask("bytes", "take_outside")).toMatchObject([{ fileBytes: null, relocations: [{ symbol: "outside", inBytes: false }] }]);
  expect(await ask("bytes", "target")).toMatchObject([{ fileBytes: null, relocations: [] }]);
});

test("the relocations come in the order of the file, or only those that write in a range", async () => {
  const target = { address: "0x1302", type: "R_X86_64_RELATIVE", size: 8, symbol: null, addend: null, to: "target" };
  const outside = { address: "0x130d", type: "R_X86_64_64", size: 8, symbol: "outside", addend: null, to: null };
  expect(await ask("relocations")).toEqual([target, outside]);
  expect(await ask("relocations", "0x1309", "1")).toEqual([target]); // its last byte
  expect(await ask("relocations", "0x130a", "3")).toEqual([]);
  expect(await ask("relocations", "0x130a", "4")).toEqual([outside]);
});
