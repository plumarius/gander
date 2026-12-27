import { describeData, FileValues, findStrings, findUses, locate, type OpenImage, placedText, sizeOfData, usesOfString, ValueLines } from "../../engine/index.ts";
import { type Address, address, hex } from "../../shared/index.ts";
import type { CodeCommand } from "./command.ts";
import { Item } from "../output.ts";
import { findAddress } from "./findAddress.ts";
import { codeUseItem, namedItem, uniqueItems, useItem, useRow } from "./items.ts";
import { relocationItem } from "./relocations.ts";
import { type MemoryPart, saveBytes } from "./saveBytes.ts";

const commentItem = ({ at, comment }: { at: Address; comment: string }) => new Item({ address: hex(at), comment }, `${hex(at)} ${comment}`);

const WIDTH = 16;

export const dataCommands: Record<string, CodeCommand> = {
  uses: {
    needs: "code", inProject: "uses",
    summary: "The code that calls a function or uses data, and the pointers to it",
    args: "<address>",
    run: (opened, [text]) => {
      const at = findAddress(opened, text!);
      if (typeof at === "object") return at;
      return findUses(opened, locate(opened, at)!).map((use) => useRow(opened, use));
    },
  },
  strings: {
    needs: "code", inProject: "eachFile",
    summary: "The strings in the data, and what uses each one. Also the texts that the code compares or writes as numbers, with the address of the code. With a text, only those that have it. Without one, those with less than 4 letters and short ones that nothing uses are left out",
    args: "[text]",
    run: (opened, [text = ""]) => {
      const found = findStrings(opened, text);
      // There can be a hundred thousand, and most times only some are printed.
      return { length: found.length, ifEmpty: "A text that the program makes when it runs, such as one that it decrypts, is not in the file", slice: (start, end) => found.slice(start, end).map((string) => {
        const uses = string.code === null ? uniqueItems(usesOfString(opened, string).map((use) => useItem(opened, use))) : [codeUseItem(opened, string.address, string.code)];
        return { address: hex(string.address), text: string.text, usedBy: uses };
      }) };
    },
  },
  value: {
    needs: "code",
    summary: "The value of a variable, with its type. What is left out inside { } is zero",
    args: "<address>",
    run: (opened, [text]) => {
      const at = findAddress(opened, text!);
      if (typeof at === "object") return at;
      const variable = opened.variables.at(at);
      if (!variable) return { problem: `the file does not say which type ${text} has. The command bytes shows what is there` };
      const lines = new ValueLines(new FileValues(opened), variable, [], Infinity);
      return lines.between(0, lines.total).map(({ address, text, comments }) => ({ address: hex(address), value: text.map(({ text }) => text).join(""), comments: comments.map(commentItem) }));
    },
  },
  bytes: {
    needs: "code", options: ["output"],
    summary: "The bytes from a name or address, as the program has them when it starts. fileBytes is what the file has, when it is something else. Without a size, those of the thing that is there, such as a variable, a string or a whole section",
    args: "<address> [size]",
    run: (opened, [text, sizeText], _author, { output }) => {
      const at = findAddress(opened, text!);
      if (typeof at === "object") return at;
      const size = sizeText !== undefined ? Number(sizeText) : Number(opened.image.sections.find(({ name, address }) => name === text && address === at)?.size ?? sizeOfData(opened, at));
      if (!Number.isInteger(size) || size < 1) return { problem: `${sizeText} is not a size` };

      const parts = partsOf(opened, at, size);
      if (output !== null) return saveBytes(opened, output, parts, size);
      const rows = parts.flatMap((part) => Array.from({ length: Math.ceil(part.size / WIDTH) }, (_, i) => describeData(opened, address(part.at + BigInt(i * WIDTH)), Math.min(WIDTH, part.size - i * WIDTH))));
      return withoutZeros(rows).map((row) => ({
        address: hex(row.address),
        bytes: row.bytes.length > WIDTH ? new Item(row.bytes.toHex(), `(${row.bytes.length} zeros)`) : row.bytes.toHex(),
        text: row.bytes.length > WIDTH ? null : Buffer.from(row.bytes).toString("latin1").replace(/[^ -~]/g, "."),
        inFile: row.inFile,
        fileBytes: row.fileBytes && row.fileBytes.toHex(),
        relocations: row.relocations.map(relocationItem),
        section: row.section,
        names: row.names.map(({ at, name }) => namedItem(at, name)),
        pointers: row.pointers.map(({ at, reference }) => new Item({ address: hex(at), to: placedText(reference) }, `${hex(at)} ${placedText(reference)}`)),
        comments: row.comments.map(commentItem),
      }));
    },
  },
};

/** The memory from an address, with one part for each mapping. The next mapping can start where one ends, as in a core dump. */
function partsOf({ memory }: OpenImage, at: Address, size: number): MemoryPart[] {
  const parts: MemoryPart[] = [];
  for (let [next, left] = [at, size]; left > 0;) {
    const mapping = memory.mappingOf(next);
    if (!mapping) break;
    const part = { at: next, size: Math.min(left, Number(mapping.address + mapping.size - next)) };
    parts.push(part);
    next = address(next + BigInt(part.size));
    left -= part.size;
  }
  return parts;
}

type DataRow = ReturnType<typeof describeData>;

/** Makes one row of three or more that only have zeros, because hundreds of them hide the rest. */
function withoutZeros(rows: readonly DataRow[]): DataRow[] {
  const isEmpty = (row: DataRow | undefined, like: DataRow) => row !== undefined && row.section === like.section && row.fileBytes === null && row.names.length + row.pointers.length + row.comments.length + row.relocations.length === 0 && row.bytes.every((byte) => byte === 0);
  const result: DataRow[] = [];
  for (let i = 0; i < rows.length;) {
    const [row, start] = [rows[i]!, i++];
    while (isEmpty(row, row) && isEmpty(rows[i], row)) i++;
    const same = rows.slice(start, i);
    if (same.length < 3) result.push(...same);
    else result.push({ ...row, bytes: Buffer.concat(same.map(({ bytes }) => bytes)), inFile: same.reduce((sum, { inFile }) => sum + inFile, 0) });
  }
  return result;
}
