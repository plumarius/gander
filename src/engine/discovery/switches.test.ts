import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import { address } from "../../shared/index.ts";
import { analyzeImage } from "../openImage.ts";

const decoder = await openDecoder();

/** The functions with code of a fixture. */
async function read(name: string) {
  const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures", name)).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return [...analyzeImage(decoder, loaded.image, await readDebugInfo(loaded.image, bytes), bytes).functions].filter((entry) => entry.kind === "code");
}

test("the switches and the catch block of a C++ file are part of its functions", async () => {
  // Built from switches.cpp. The expected values come from llvm-objdump.
  const functions = await read("elf/switches.so");
  expect(functions.map(({ ranges }) => ranges)).toEqual([
    [{ address: address(0x1620n), size: 105 }],
    [{ address: address(0x1690n), size: 105 }],
    [{ address: address(0x1700n), size: 40 }],
    [{ address: address(0x1730n), size: 9 }],
  ]);
  expect(functions.flatMap(({ switches }) => switches)).toEqual([
    { from: address(0x1639n), table: address(0x4a8n), size: "checked", first: 0n, otherwise: address(0x1682n), targets: [0x163bn, 0x1673n, 0x1655n, 0x1664n, 0x1646n].map(address) },
    { from: address(0x16a4n), table: address(0x4bcn), size: "inferred", first: 0n, otherwise: null, targets: [0x16a6n, 0x16e2n, 0x16c4n, 0x16d3n, 0x16b5n].map(address) },
  ]);
});

test("a table of bytes can say which entry of the other table each value uses, but not a buffer that the program writes", async () => {
  const [one, two, other] = [0x180001186n, 0x18000118cn, 0x180001192n].map(address);
  expect((await read("pe/library.dll")).flatMap(({ switches }) => switches)).toEqual([
    { from: address(0x180001184n), table: address(0x180001196n), size: "checked", first: 5n, otherwise: other!, targets: [one!, two!, one!, other!, two!, one!] },
    { from: address(0x180001205n), table: address(0x1800020f8n), size: "inferred", first: 0n, otherwise: null, targets: [0x180001207n, 0x18000120dn, 0x180001213n].map(address) },
  ]);
});
