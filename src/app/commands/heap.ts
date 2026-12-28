import { findUses, type HeapBlock, type OpenImage, readHeaps } from "../../engine/index.ts";
import { hex } from "../../shared/index.ts";
import type { CodeCommand } from "./command.ts";
import { findAddress } from "./findAddress.ts";
import { uniqueItems, useItem } from "./items.ts";

/** How many bytes of a block to show. */
const START = 24;
/** The blocks to show before one, because a block that is broken most times got it from the one before. */
const BEFORE = 2;

const countOf = (blocks: readonly HeapBlock[], state: HeapBlock["state"]) => blocks.filter((block) => block.state === state).length;

function blockRow(opened: OpenImage, { address, size, state, problem }: HeapBlock) {
  const bytes = opened.memory.read(address, Math.min(START, size || START));
  return {
    address: hex(address), size, state, problem,
    bytes: bytes.toHex(), text: Buffer.from(bytes).toString("latin1").replace(/[^ -~]/g, "."),
    usedBy: uniqueItems(findUses(opened, { kind: "data", at: address, size: 1 }).map((use) => useItem(opened, use))),
  };
}

export const heapCommands: Record<string, CodeCommand> = {
  heap: {
    needs: "code",
    summary: "The heaps of glibc in a core dump, and the first place where each one is broken. With an address, the block of malloc that has it, with the ones next to it. With all, all the blocks",
    args: "[address|all]",
    run: (opened, [text]) => {
      if (opened.image.type !== "core") return { problem: "only a core dump has a heap. The command run stops at the first bad write to one with --at bad-write" };
      const heaps = readHeaps(opened);
      if (heaps.length === 0) return { problem: "there is no heap of glibc in it" };
      if (text === undefined) {
        return heaps.map(({ start, end, kind, blocks }) => {
          const wrong = blocks.find(({ problem }) => problem !== null);
          return {
            address: hex(start), size: Number(end - start), kind, blocks: blocks.length,
            used: countOf(blocks, "used"), cached: countOf(blocks, "cached"), free: countOf(blocks, "free"),
            broken: wrong ? `${hex(wrong.address)}: ${wrong.problem}` : null,
          };
        });
      }
      const all = heaps.flatMap(({ blocks }) => blocks);
      if (text === "all") return { length: all.length, slice: (start, end) => all.slice(start, end).map((block) => blockRow(opened, block)) };
      const at = findAddress(opened, text);
      if (typeof at === "object") return at;
      const heap = heaps.find(({ start, end }) => at >= start && at < end);
      const index = heap ? heap.blocks.findLastIndex(({ address }) => address <= at) : -1;
      if (!heap || index < 0) return { problem: `${text} is not in a block of a heap` };
      return heap.blocks.slice(Math.max(0, index - BEFORE), index + 2).map((block) => ({ has: block === heap.blocks[index] ? `${hex(at)} is at +${hex(at - block.address)}` : null, ...blockRow(opened, block) }));
    },
  },
};
