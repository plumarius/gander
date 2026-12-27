import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { type Image, loadImage, readDebugInfo } from "../../loaders/index.ts";
import { address } from "../../shared/index.ts";
import { describeValues } from "../inference/describeValues.ts";
import { createListing } from "../listing/listing.ts";
import { analyzeImage, openImage, type OpenImage } from "../openImage.ts";
import { locate } from "../session/place.ts";
import { codePlaceText } from "../uses/describeUse.ts";
import { findUses } from "../uses/findUses.ts";
import { at, discover } from "./testDiscover.ts";

const decoder = await openDecoder();

// Built from cold.c by GCC. The other one has no symbols.
async function read(name: string): Promise<Parameters<typeof openImage>> {
  const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures", name)).bytes();
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return [decoder, loaded.image, await readDebugInfo(loaded.image, bytes), bytes];
}

const UPDATE = address(0x1050n);
const UPDATE_PART = address(0x1030n);

/** An instruction in the part. */
const INSIDE = address(0x1037n);
/** The linker describes the start of its stubs as a function. */
const STUBS = address(0x1000n);

function codeAt(open: OpenImage, start: bigint) {
  const entry = open.functions.at(address(start))!;
  if (entry.kind !== "code") throw new Error("it is a stub");
  return entry;
}

test.each(["elf/cold.so", "elf/cold-stripped.so"])("a part that the compiler moved away belongs to its function: %s", async (name) => {
  const open = analyzeImage(...await read(name));
  expect([...open.functions].filter(({ kind }) => kind === "code").map((entry) => entry.address)).toEqual([STUBS, UPDATE]);
  expect(codeAt(open, UPDATE)).toMatchObject({ address: UPDATE, ranges: [{ address: UPDATE, size: 0x2b }, { address: UPDATE_PART, size: 0x16 }], parts: [{ address: UPDATE_PART, size: 0x16 }], otherEntries: [] });
  expect(codeAt(open, UPDATE_PART).address).toBe(UPDATE);
  expect([open.functions.has(UPDATE), open.functions.has(UPDATE_PART), open.functions.startOf(INSIDE), open.functions.partOf(INSIDE)]).toEqual([true, false, UPDATE, UPDATE_PART]);
  // The jumps between them are inside the function now.
  expect(findUses(open, locate(open, UPDATE)!)).toEqual([]);
});

test("the listing has the part at the end, with the values of the function", async () => {
  const open = analyzeImage(...await read("elf/cold.so"));
  const rows = createListing(open, codeAt(open, UPDATE));
  const from = rows.findIndex(({ kind }) => kind === "part");
  expect(rows[from - 1]).toMatchObject({ address: 0x107an });
  expect(rows[from]).toEqual({ kind: "part", address: UPDATE_PART, name: "update.cold", comment: null });
  const part = rows.slice(from + 1);
  expect(part.map((row) => row.kind === "instruction" && row.depth)).toEqual([24, 24, 24, 24, 24, 24]);
  expect(part.map((row) => row.kind === "instruction" && row.block.first)).toEqual(part.map(() => UPDATE_PART));
  expect(part.map((row) => (row.kind === "instruction" ? row.meaning?.operand ?? null : null))).toEqual(["entry->name", "entry->key", null, "entry->used", null, null]);
  expect(describeValues(open, codeAt(open, UPDATE)).frame!.map(({ name }) => name)).toEqual(["saved_rbx", "saved_rbp", "return_address"]);
});

test("a part without a symbol has a name that leads to it", async () => {
  const open = analyzeImage(...await read("elf/cold-stripped.so"));
  expect(codePlaceText(open, INSIDE)).toBe("update.cold_1030+0x7");
  expect(open.names.find("update.cold_1030")).toEqual([UPDATE_PART]);
});

test("a function that changes while the analysis runs always has an answer", async () => {
  const open = openImage(...await read("elf/cold.so"));
  for (const _ of open.functions.discover()) {
    for (const start of [UPDATE, UPDATE_PART]) createListing(open, open.functions.at(start)!);
    expect(open.functions.startOf(INSIDE)).not.toBeNull();
  }
});

const partAt = (offset: number): Image["symbols"][number] => ({ name: "f.cold", sourceName: "f.cold", address: at(offset), size: 0n, kind: "function", binding: "local", isHidden: false, table: "static", version: null });

test("only code that one function jumps to and nothing calls is a part", () => {
  // 0: jne 16; 2: call 18; 7: ret; 8: jne 16; 10: ret; 16: jmp 7; 18: ret
  const hex = (first: string) => `750e ${first} c3 7506 c3 cccccccccc ebf5 c3`;
  const starts = (hints: number[], first: string) => discover(hex(first), { symbols: [16, 18].map(partAt), functionHints: hints.map((offset) => ({ address: at(offset), origin: "symbol" })) }).map(({ address }) => address);
  expect(starts([0, 16, 18], "e80b000000")).toEqual([at(0), at(18)]);
  expect(starts([0, 8, 16, 18], "e80b000000")).toEqual([at(0), at(8), at(16), at(18)]); // two functions jump to it
  expect(starts([0, 16, 18], "e809000000")).toEqual([at(0), at(16), at(18)]); // there is a call to it
});

test("no code is lost when a part jumps to another part", () => {
  // 0: jne 8; 2: ret; 8: jne 16; 10: jmp 2; 16: jmp 2
  for (const hints of [[0, 8, 16], [16, 8, 0]]) {
    const functionHints = hints.map((offset) => ({ address: at(offset), origin: "symbol" as const }));
    expect(discover("7506 c3 cccccccccc 7506 ebf4 cccccccc ebf0", { symbols: [8, 16].map(partAt), functionHints })).toMatchObject([
      { address: at(0), ranges: [{ address: at(0), size: 3 }, { address: at(8), size: 4 }, { address: at(16), size: 2 }], parts: [{ address: at(8) }, { address: at(16) }] },
    ]);
  }
});

test("a function never returns when its part does not either", () => {
  // 0: call 7; 5: ret; 6: int3; 7: jne 13; 9: jmp 9; 11: int3; 12: nop; 13: jmp 13
  const functionHints = [0, 12].map((offset) => ({ address: at(offset), origin: "symbol" as const }));
  expect(discover("e802000000 c3 cc 7504 ebfe cc 90 ebfe", { symbols: [partAt(12)], functionHints })).toMatchObject([
    { address: at(0), ranges: [{ size: 5 }] },
    { address: at(7), ranges: [{ address: at(7), size: 4 }, { address: at(13), size: 2 }], parts: [{ address: at(12), size: 3 }] },
  ]);
});

test("a part that the file gives to a function is there, also in Windows", async () => {
  const open = analyzeImage(...await read("pe/library.dll"));
  const [split, rare] = [address(0x180001000n), address(0x18000104en)];
  expect(codeAt(open, split).parts).toEqual([{ address: rare, size: 7 }]);
  expect(codeAt(open, rare).address).toBe(split);
});
