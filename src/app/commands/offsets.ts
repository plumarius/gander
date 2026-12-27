import { codePlaceText, findOffsets, OFFSET_KINDS, type OffsetUse } from "../../engine/index.ts";
import { hex } from "../../shared/index.ts";
import type { CodeCommand } from "./command.ts";

const OFFSET = /^([+-]?)(0x[0-9a-f]+|\d+)$/i;

export const offsetCommands: Record<string, CodeCommand> = {
  offset: {
    needs: "code", inProject: "eachFile",
    options: ["own"],
    summary: "The code that uses what is at an offset from a register, such as a member of a struct: 0x150 finds [rbx + 0x150], also as a part of more bytes, after those that start there. The stack is left out. With a kind, only write, read, address or add",
    args: "<offset> [kind]",
    run: (opened, [text, kind], _, { own }) => {
      const [, sign, number] = OFFSET.exec(text!) ?? [];
      if (number === undefined) return { problem: `${text} is not an offset, such as 0x150, or -- -8 for one before the register` };
      if (kind !== undefined && !OFFSET_KINDS.includes(kind as OffsetUse["how"])) return { problem: `${kind} is not one of ${OFFSET_KINDS.join(", ")}` };
      const { code, functions, known } = opened;
      const found = findOffsets(opened, sign === "-" ? -BigInt(number) : BigInt(number), (start) => !own || !known.at(functions.realStart(start))?.library)
        .filter(({ how }) => kind === undefined || how === kind);
      return { length: found.length, slice: (start, end) => found.slice(start, end).map(({ address, how, size }) => {
        const { mnemonic, operands } = code.text(code.positionOf(address)!);
        return { address: hex(address), how, size, where: codePlaceText(opened, address), code: `${mnemonic} ${operands}` };
      }) };
    },
  },
};
