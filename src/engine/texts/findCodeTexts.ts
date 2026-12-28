import type { Instruction } from "../../decoder/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Code } from "../code/code.ts";
import type { CodeFunction } from "../discovery/function.ts";
import { readFunction } from "../listing/instructions.ts";
import { type EqualByte, TextRegisters } from "./registers.ts";

/** A text that is in the instructions and not in the data. */
export interface CodeText {
  /** The first instruction that compares or writes a part of it. */
  address: Address;
  text: string;
  how: "compare" | "write";
  /** The code compares it with capitals and without them. */
  inAnyCase: boolean;
  /** How many instructions have a part of it. */
  parts: number;
}

/** Shorter ones are most times numbers. */
const MIN_TEXT = 3;

/** The comparisons that were equal on a path, the last one first. */
interface Equal { bytes: readonly EqualByte[]; before: Equal | null; isLast: boolean }
interface Path { registers: TextRegisters; equal: Equal | null }
interface CodeBlock { first: Address; instructions: Instruction[]; next: Address[] }

/**
 * The texts that a function compares or writes with numbers. The compiler does so for short ones: `strcmp(s, "GET") == 0` is
 * three comparisons in a row, and the code goes on only when each one is equal. A longer one has eight letters in each number.
 */
export function findCodeTexts(code: Code, entry: CodeFunction): CodeText[] {
  const blocks = readBlocks(code, entry);
  const before = new Map<Address, Set<Address>>();
  for (const { first, next } of blocks.values()) for (const to of next) before.set(to, (before.get(to) ?? new Set()).add(first));
  const entries = new Set<Address>([entry.address, ...entry.otherEntries]);

  // Only a block that comes after one other block knows what is in the registers.
  const isStart = (at: Address) => entries.has(at) || before.get(at)?.size !== 1;
  const found = new Map<string, CodeText>();
  const add = (text: CodeText) => found.set(`${text.address} ${text.text}`, text);
  const compared: Equal[] = [];
  const paths: [Address, Path][] = [...blocks.keys()].filter(isStart).map((at) => [at, { registers: new TextRegisters(code.calls.changedMask), equal: null }]);
  for (let path = paths.pop(); path; path = paths.pop()) {
    const [at, start] = path;
    const block = blocks.get(at)!;
    writtenIn(code, block, start.registers.fork()).forEach(add);
    const after = followBlock(code, block, start, compared);
    for (const to of new Set(block.next)) if (!isStart(to) && blocks.has(to)) paths.push([to, after(to)]);
  }
  for (const equal of compared) if (equal.isLast) textsCompared(equal).forEach(add);
  return [...found.values()].sort((a, b) => (a.address < b.address ? -1 : 1));
}

function readBlocks(code: Code, entry: CodeFunction): Map<Address, CodeBlock> {
  const instructions: (Instruction | null)[] = Array.from(readFunction(code, entry), (piece) => (piece.kind === "instruction" ? piece.instruction : null));
  const cases = new Map(entry.switches.map(({ from, targets }) => [from, targets]));
  const starts = new Set<Address>([entry.address, ...entry.otherEntries, ...entry.switches.flatMap(({ targets }) => targets)]);
  for (const instruction of instructions) if (instruction && "to" in instruction.flow && instruction.flow.kind !== "call" && instruction.flow.to !== null) starts.add(instruction.flow.to);

  const blocks = new Map<Address, CodeBlock>();
  let current: CodeBlock | null = null;
  for (const instruction of instructions) {
    if (instruction === null) {
      current = null;
      continue;
    }
    const at = code.addressOf(instruction.offset);
    if (!current || starts.has(at)) {
      current?.next.push(at);
      blocks.set(at, current = { first: at, instructions: [], next: [] });
    }
    current.instructions.push(instruction);
    const { flow } = instruction;
    if (flow.kind === "next" || flow.kind === "call") continue;
    current.next = cases.get(at)?.slice() ?? ("to" in flow && flow.to !== null ? [flow.to] : []);
    if (flow.kind === "conditionalJump") {
      const next: CodeBlock = { first: code.addressOf(instruction.offset + instruction.size), instructions: [], next: [] };
      current.next.push(next.first);
      starts.add(next.first);
    }
    current = null;
  }
  return blocks;
}

/** Goes through a block, and gives what is known in each block after it. */
function followBlock(code: Code, { instructions }: CodeBlock, { registers, equal }: Path, compared: Equal[]): (to: Address) => Path {
  for (const instruction of instructions) {
    const { flow, asksEqual } = instruction;
    if (asksEqual && registers.equal.length > 0) {
      const next: Equal = { bytes: registers.equal, before: equal, isLast: true };
      if (equal) equal.isLast = false;
      compared.push(next);
      if (flow.kind === "conditionalJump") {
        const whenEqual = flow.condition === "equal" ? flow.to : code.addressOf(instruction.offset + instruction.size);
        return (to) => ({ registers: registers.fork(), equal: to === whenEqual ? next : equal });
      }
    }
    registers.apply(instruction, code.addressOf(instruction.offset));
    if (flow.kind === "call") equal = null;
  }
  return () => ({ registers: registers.fork(), equal });
}

/** The texts that all the comparisons of a path make together. */
function textsCompared(last: Equal): CodeText[] {
  const things = new Map<string, Map<number, Part>>();
  for (let equal: Equal | null = last; equal; equal = equal.before) {
    for (const { base, offset, is, inAnyCase, at } of equal.bytes) {
      const parts = things.get(base) ?? new Map<number, Part>();
      things.set(base, parts);
      // The high bytes of a number are zero when the code only wants the low ones.
      if (is !== 0 || !parts.has(offset)) parts.set(offset, { is, inAnyCase, at });
    }
  }
  return [...things.values()].flatMap((parts) => joinParts(parts, "compare"));
}

/** The texts that a block writes with numbers, as `mov dword ptr [rdi], 0x3254524b` does. */
function writtenIn(code: Code, { instructions }: CodeBlock, registers: TextRegisters): CodeText[] {
  const texts: CodeText[] = [];
  const things = new Map<string, Map<number, Part>>();
  for (const instruction of instructions) {
    const { operation } = instruction;
    const at = code.addressOf(instruction.offset);
    if (operation.kind === "store" && operation.width <= 8) {
      const { base, offset } = registers.placeOf(operation.at);
      const number = operation.from === null ? operation.number : registers.numberIn(operation.from);
      const parts = things.get(base) ?? new Map<number, Part>();
      things.set(base, parts);
      for (let i = 0; i < operation.width; i++) {
        if (number === null) parts.delete(offset + i);
        else parts.set(offset + i, { is: Number(BigInt.asUintN(64, number) >> BigInt(i * 8) & 0xffn), inAnyCase: false, at });
      }
    }
    registers.apply(instruction, at);
    if (instruction.flow.kind !== "call") continue;
    for (const parts of things.values()) texts.push(...joinParts(parts, "write"));
    things.clear();
  }
  return [...texts, ...[...things.values()].flatMap((parts) => joinParts(parts, "write"))];
}

interface Part { is: number; inAnyCase: boolean; at: Address }

/** The letters that are one after another. */
function joinParts(parts: ReadonlyMap<number, Part>, how: CodeText["how"]): CodeText[] {
  const texts: CodeText[] = [];
  let run: Part[] = [];
  const end = () => {
    const text = String.fromCharCode(...run.map(({ is }) => is));
    const places = new Set(run.map(({ at }) => at));
    if (text.length >= MIN_TEXT && /[a-z0-9]/i.test(text)) texts.push({ address: [...places].reduce((a, b) => (a < b ? a : b)), text, how, inAnyCase: run.some(({ inAnyCase }) => inAnyCase), parts: places.size });
    run = [];
  };
  let before = NaN;
  for (const [offset, part] of [...parts].sort(([a], [b]) => a - b)) {
    const isLetter = part.is >= 0x20 && part.is < 0x7f;
    if (offset !== before + 1 || !isLetter) end();
    if (isLetter) run.push(part);
    before = offset;
  }
  end();
  return texts;
}
