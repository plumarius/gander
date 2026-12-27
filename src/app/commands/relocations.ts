import { describePointer, placedText, type OpenImage, type Relocation, sizeOfData } from "../../engine/index.ts";
import { type Address, hex, signedHex } from "../../shared/index.ts";
import { Item, type Row } from "../output.ts";
import type { CodeCommand } from "./command.ts";
import { findAddress } from "./findAddress.ts";

/** How many are printed without --limit. A program can have a hundred thousand. */
const USUAL = 100;

/** Such as `0x3000 R_X86_64_COPY table (not in these bytes)`. */
const relocationText = ({ address, type, symbol, isDone }: Relocation) => `${hex(address)} ${type}${symbol === null ? "" : ` ${symbol}`}${isDone ? "" : " (not in these bytes)"}`;

/** Bytes in the answer, such as those of an instruction. */
interface Shown { address: Address; bytes: Uint8Array }

/** For an instruction. `before`: the one in the row before, which already says what the loader writes in both. null: there is nothing to say. */
export function relocationsNote(opened: OpenImage, { address: at, bytes }: Shown, before: Shown | null): string | null {
  const isNext = before !== null && before.address + BigInt(before.bytes.length) === at;
  const found = opened.relocations.ofLoader(at, bytes.length).filter(({ address }) => !isNext || address >= at);
  if (found.length === 0) return null;
  const nameOf = ({ to }: Relocation) => (to === null ? null : opened.names.at(to));
  return `the loader writes here: ${found.map((each) => [relocationText(each), nameOf(each)].filter(Boolean).join(" ")).join(", ")}`;
}

export const relocationItem = (relocation: Relocation) =>
  new Item({ address: hex(relocation.address), type: relocation.type, symbol: relocation.symbol, inBytes: relocation.isDone }, relocationText(relocation));

export const relocationCommands: Record<string, CodeCommand> = {
  relocations: {
    needs: "code",
    summary: "What the file asks the loader to write in memory, in the order of its tables. With an address, only those that write there. Those of an object are for the linker, and gander already did them",
    args: "[address] [size]",
    run: (opened, [text, sizeText]) => {
      const { relocations, image: { details: { format } } } = opened;
      if (format !== "elf") return { problem: "gander only shows the relocations of ELF files" };
      if (text === undefined) return { length: relocations.count, usual: USUAL, slice: (start, end) => relocations.slice(start, end).map((each) => describe(opened, each)) };
      const at = findAddress(opened, text);
      if (typeof at === "object") return at;
      const size = sizeText === undefined ? sizeOfData(opened, at) : Number(sizeText);
      if (!Number.isInteger(size) || size < 1) return { problem: `${sizeText} is not a size` };
      return relocations.in(at, size).map((each) => describe(opened, each));
    },
  },
};

function describe(opened: OpenImage, { address, type, size, symbol, addend, to }: Relocation): Row {
  return { address: hex(address), type, size, symbol, addend: to === null && addend !== 0n ? signedHex(addend) : null, to: to === null ? null : placedText(describePointer(opened, to)) };
}
