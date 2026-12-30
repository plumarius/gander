import { expect, test } from "bun:test";
import type { Image } from "../../../loaders/index.ts";
import { address } from "../../../shared/index.ts";
import type { Memory } from "../../memory.ts";
import type { PointerIndex } from "../../uses/pointerIndex.ts";
import { findTypedTables } from "./rtti.ts";

test("a damaged file where thousands of hierarchies use the same bytes does not use all the memory", () => {
  const [LOCATORS, HIERARCHIES, LIST, ROOT, LEAF, TYPE] = [0x1000000, 0x2000000, 0x3000000, 0x4000000, 0x5000000, 0x6000000];
  const [tables, bases] = [2000, 1000];
  const readInt32 = (place: bigint) => {
    const [region, index] = [Number(place) & 0xf000000, (Number(place) & 0xffffff) / 4];
    if (region === LOCATORS) return [1, 0, 0, TYPE, HIERARCHIES + 8 * Math.floor(index / 6), Number(place) - 20][index % 6]!;
    if (region === HIERARCHIES) return index % 2 === 0 ? bases : LIST; // each one starts 8 bytes after the one before
    if (region === LIST) return index === 0 ? ROOT : LEAF;
    return [TYPE, region === ROOT ? bases - 1 : 0, 0, -1, 0][index]!;
  };
  const image = { details: { format: "pe", pe: {} }, mappings: [{ address: address(0n) }] } as unknown as Image;
  const pointers = { to: () => Array.from({ length: tables }, (_, index) => ({ at: address(BigInt(8 * index)), to: address(BigInt(LOCATORS + 24 * index)) })) } as unknown as PointerIndex;
  const found = findTypedTables(image, { readInt32 } as unknown as Memory, pointers);
  expect(found).toHaveLength(tables);
  expect(found.filter(({ hierarchy }) => hierarchy !== null)).toHaveLength(500);
});
