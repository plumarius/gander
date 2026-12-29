import { expect } from "bun:test";
import { openDecoder } from "../../decoder/index.ts";
import { CallFrames, type Image, LINUX } from "../../loaders/index.ts";
import { address, fileOffset } from "../../shared/index.ts";
import { Code } from "../code/code.ts";
import { type Corrections, NO_CORRECTIONS } from "../corrections/corrections.ts";
import { Memory } from "../memory.ts";
import { Functions } from "./functions.ts";

const decoder = await openDecoder();
const BASE = 0x1000n;
export const at = (offset: number) => address(BASE + BigInt(offset));

/** Discovers functions in code at 0x1000, with data at 0x2000. The first byte is the entry point. */
export function discover(hex: string, {
  fixedAddress = false, imports = [], codeExtents = [], pointers = [], sections = [], symbols = [], choices = [], functionHints = [{ address: at(0), origin: "entry" }],
}: Partial<Image> = {}, data = new BigUint64Array(), corrections: Corrections = NO_CORRECTIONS) {
  const code = Uint8Array.fromHex(hex.replaceAll(/\s/g, ""));
  const bytes = new Uint8Array([...code, ...new Uint8Array(data.buffer)]);
  const map = (at: bigint, from: number, length: number, execute: boolean) => ({
    address: address(at), size: BigInt(length), source: { offset: fileOffset(BigInt(from)), size: BigInt(length) }, permissions: { read: true, write: false, execute },
  });
  const mappings = [map(BASE, 0, code.length, true), map(0x2000n, code.length, data.byteLength, false)];
  const image: Image = {
    platform: LINUX, type: "executable", ownName: null, libraries: [], buildId: null, fixedAddress, entry: at(0), mappings, sealed: [], variableSlots: [], sections, symbols, imports, coverage: [], diagnostics: [], guardedCode: [], handlerSlots: [], conventions: new Map(), choices, constructors: [], copies: [], threadData: null, threadSlots: [], codeExtents, pointers, functionHints, debugSections: [],
    details: { format: "elf", elf: { interpreter: null, relocations: [], relocationSymbols: [], otherSymbols: [] } },
  };
  const open = () => new Functions(new Code(decoder, image, new Memory(image, bytes)), new Memory(image, bytes), image, [], () => CallFrames.read(bytes), corrections);
  const functions = open();
  for (const _ of functions.discover());
  const restored = open();
  restored.restore(functions.result!);
  expect([...restored]).toEqual([...functions]);
  return [...functions];
}
