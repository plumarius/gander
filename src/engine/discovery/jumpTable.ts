import type { Instruction } from "../../decoder/index.ts";
import { type Address, address } from "../../shared/index.ts";
import type { Code } from "../code/code.ts";
import type { Memory } from "../memory.ts";
import type { PathValues, Value } from "./values.ts";

/**
 * A place that a computed jump reads its target from. `limit` is what the program checks about the
 * index on the way to the jump. "exact": it compares it. "atMost": it only keeps the low bits, or
 * nothing, because the compiler knows that the index is valid.
 */
export interface JumpTable {
  address: Address;
  limit: { kind: "exact" | "atMost"; entries: number };
  /** The entries are distances from here. null: they are addresses. */
  base: Address | null;
  /** A table with one byte for each value, which says the entry. The compiler of Microsoft makes one when many values have the same target. Without an exact limit nothing says where it ends, so only the entries are known. */
  bytes: Address | null;
  /** The value that goes to the first entry. For `case 5:` and more, the code subtracts 5 before it uses the table. null: nothing says which values go to each entry. */
  first: bigint | null;
  /** The size of the index, when it has fewer than 4 bytes. */
  narrow: number | null;
  /** Where the values without an entry go. null: nothing says it. */
  otherwise: Address | null;
}

/** A switch with more cases than this is not credible. */
const MAX_ENTRIES = 1 << 16;

/** The table that a computed jump reads, such as the one of a switch. */
export function findJumpTable({ operation }: Instruction, values: PathValues, memory: Memory): JumpTable | null {
  let target: Value;
  if (operation.kind === "jumpToRegister") target = values.register(operation.register);
  else if (operation.kind === "jumpToMemory") target = values.load(operation.from, 8);
  else return null;

  const base = target.kind === "sum" ? target.base : null;
  const entry = target.kind === "sum" ? target.entry : target;
  if (entry.kind !== "entry" || entry.width !== entrySize(base)) return null;
  const source = entry.index.kind === "unknown" && values.limitOf(entry.index) === null ? entry.index.byteOf : null;
  const byteOf = source && !memory.canChange(source.table) ? source : null; // a buffer of the program, as in `switch (buffer[i])`, is not a table
  const index = byteOf?.index ?? entry.index;
  const known = values.limitOf(index);
  const limit = byteOf && known?.from !== "checked" ? null : known; // the low bits of the index say nothing about the entries
  const common = { address: entry.table, base, bytes: byteOf?.table ?? null, first: byteOf && !limit ? null : index.kind === "unknown" ? -index.added : 0n, narrow: values.narrowSizeOf(index), otherwise: limit?.from === "checked" ? limit.otherwise : null };
  if (!limit || limit.below > MAX_ENTRIES) return { ...common, limit: { kind: "atMost", entries: MAX_ENTRIES } };
  return { ...common, limit: { kind: limit.from === "checked" ? "exact" : "atMost", entries: Number(limit.below) } };
}

/** The value that goes to the first of the entries. In one byte, 0xd0 and -0x30 are the same: all negative values of a small number are more often large ones without sign. */
export function firstValue({ first, narrow }: JumpTable, entries: number): bigint | null {
  return first !== null && narrow !== null && first + BigInt(entries) <= 0n ? BigInt.asUintN(narrow * 8, first) : first;
}

/** The targets of the table, up to its limit or to `end`. null: the entry is not in the file. */
export function* readTargets(memory: Memory, { address: table, base, bytes, limit }: Pick<JumpTable, "address" | "base" | "bytes" | "limit">, end: Address | null): Generator<Address | null> {
  const size = entrySize(base);
  for (let i = 0; i < limit.entries; i++) {
    const index = bytes === null || limit.kind === "atMost" ? i : memory.read(address(bytes + BigInt(i)), 1)[0];
    if (index === undefined) return yield null;
    const at = address(table + BigInt(index * size));
    if (end !== null && at >= end) return;
    yield base === null ? memory.readPointer(at) : readRelative(memory, at, base);
  }
}

/** The targets of a table that only has its address and its size: compilers write addresses, or distances from the table. null: neither goes to code. */
export function readTable(memory: Memory, code: Code, table: Address, entries: number): Address[] | null {
  for (const base of [null, table]) {
    const targets = [...readTargets(memory, { address: table, base, bytes: null, limit: { kind: "exact", entries } }, null)];
    if (targets.every((to) => to !== null && code.positionOf(to) !== null && !code.isData(to))) return targets as Address[];
  }
  return null;
}

const entrySize = (base: Address | null) => (base === null ? 8 : 4);

function readRelative(memory: Memory, at: Address, base: Address): Address | null {
  const distance = memory.readInt32(at);
  return distance === null ? null : address(BigInt.asUintN(64, base + BigInt(distance)));
}
