import type { Instruction } from "../../decoder/index.ts";
import type { Import } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Code } from "../code/code.ts";
import type { Memory } from "../memory.ts";
import type { Switch } from "./function.ts";
import { findJumpTable, firstValue, type JumpTable, readTargets } from "./jumpTable.ts";
import { indexedReference, numberIn, numberReference } from "./numberReference.ts";
import { mainOf } from "./programStart.ts";
import { type Piece, skipPadding } from "./gaps.ts";
import { NO_REFERENCES, type References } from "./references.ts";
import { PathValues } from "./values.ts";

const RSP = 4;

export interface Walk {
  /** Reached instructions, merged into ranges: first those of the function, and then those of each part that the compiler moved away. */
  ranges: { start: number; end: number }[];
  /** The `otherEntries` of its surroundings. */
  otherEntries: readonly number[];
  /** Calls, and jumps that leave the function. `to` is null when the program computes it. */
  exits: { kind: "call" | "jump"; from: number; to: Address | null; slot: Address | null }[];
  switches: { from: number; table: Address | null; size: Switch["size"]; targets: Address[]; first: bigint | null; otherwise: Address | null }[];
  computedJumps: number[];
  /** Data that the code points to, and the tables of its switches. */
  data: Address[];
  /** Code whose address the code computes, as when it gives a function to another one. */
  codeReferences: number[];
  /** Everything that the code uses outside its own jumps. */
  references: References;
  /** Plain numbers with an address of code that does not look like a function. It can be one that is not aligned. */
  codeNumbers: { from: number; to: number }[];
  /** The jump tables without an exact size, and the data that ended each one. undefined: it was too early to say. */
  openTables: { table: Address; end: Address | null | undefined }[];
  invalid: number[];
  /** The function that it gives to the libc to run as `main`, if it is part of the start of the program. */
  main: Address | null;
  /** It returns, or nothing says how one of its paths ends. The jumps that leave it are only in `exits`. */
  canReturn: boolean;
}

/** What the walk of one function needs to know about the rest of the image. */
export interface Surroundings {
  code: Code;
  memory: Memory;
  /** The start of the program gives `main` to `__libc_start_main`. */
  startsAsLinux: boolean;
  /** Other places where the function can run: after an exception, or after a jump from outside. */
  otherEntries: readonly number[];
  /** The first data after a table that something else points to. null: it is too early to say. */
  dataAfter: ((table: Address) => Address | null) | null;
  /** What the user says about the targets of a jump. */
  toldTargets(jump: number): Pick<Walk["switches"][number], "table" | "targets"> | null;
  /** What a call reaches in another library. */
  importOf(call: Instruction): Import | null;
  /** The code after a call does not run. */
  neverReturns(call: Instruction): boolean;
  /** The user says that the call returns. */
  isToldToReturn(call: Instruction): boolean;
  /** The file itself says that a function starts there. */
  isStartInFile(position: number): boolean;
}

/** What the analysis needs to remember of a walk. A large program has a million functions, so the rest is worked out again. */
export type WalkSummary = Pick<Walk, "ranges" | "openTables" | "references" | "canReturn" | "codeNumbers"> & {
  /** Where the jumps that leave it go. */
  jumps: readonly number[];
};

/** Follows the code of one function from its start. `pieces`: what it owns until the next function starts, and then the same for its parts. */
export function walkFunction(pieces: readonly Piece[], { code, memory, startsAsLinux, otherEntries, dataAfter, importOf, neverReturns, isToldToReturn, isStartInFile, toldTargets }: Surroundings): Walk {
  const walk: Walk = { ranges: [], otherEntries, exits: [], switches: [], computedJumps: [], data: [], codeReferences: [], references: NO_REFERENCES, codeNumbers: [], openTables: [], invalid: [], main: null, canReturn: false };
  const references: number[] = [];
  const refer = (from: number, at: Address) => {
    const to = memory.offsetOf(at);
    if (to !== null) references.push(from, to);
  };
  const reached = new Map<number, number>(); // position -> size
  const numbers = new Map<bigint, number>(); // a plain number -> the last instruction that has it
  // Paths can share their values here: each one copies them when it starts.
  const queue = [...otherEntries, pieces[0]!.start].map((position) => ({ position, values: PathValues.atStart(code.calls.changedMask) }));

  const findMain = (called: Import | null, values: PathValues): number | null => {
    const main = startsAsLinux ? mainOf(called, values, memory) : null;
    if (main === null || code.isData(main) || code.positionOf(main) === null) return null;
    walk.main = main;
    return code.positionOf(main);
  };

  /** The padding after the calls that end the function. Another path that gets there does go on in the next function. */
  const paddings: Piece[] = [];
  const join = (position: number) => {
    if (paddings.some(({ start, end }) => position >= start && position < end)) walk.canReturn = true;
  };

  /** The piece that has a position. */
  const pieceOf = (position: number) => pieces.find(({ start, end }) => position >= start && position < end);
  const jump = (from: number, to: Address, values: PathValues) => {
    const position = code.positionOf(to);
    if (position === null || !pieceOf(position)) {
      walk.exits.push({ kind: "jump", from, to, slot: null });
      refer(from, to);
    } else if (reached.has(position)) join(position);
    else queue.push({ position, values });
  };

  /** The targets of a table, or null when they are not credible. */
  const targetsOf = (table: JumpTable): Address[] | null => {
    if (table.limit.kind === "exact") {
      const targets = [...readTargets(memory, table, null)];
      return targets.every((to) => to !== null && code.positionOf(to) !== null) ? (targets as Address[]) : null;
    }
    const end = dataAfter?.(table.address);
    walk.openTables.push({ table: table.address, end });
    if (end === undefined) return null;
    // A case can be in a part that the compiler moved away. After the last case of the function, the entries belong to something else.
    const targets: Address[] = [];
    let outside: { position: number; to: Address }[] = [];
    for (const to of readTargets(memory, table, end)) {
      const position = to === null ? null : code.positionOf(to);
      if (position === null) break;
      if (!pieceOf(position)) {
        if (table.base !== null) break; // past the end of a table of distances, each entry gives some address that has code
        outside.push({ position, to: to! });
        continue;
      }
      if (outside.some((other) => code.block(other.position)[0]!.flow.kind === "invalid")) break;
      targets.push(...outside.map((other) => other.to), to!);
      outside = [];
    }
    return targets.length > 1 ? targets : null;
  };

  const choose = (found: Walk["switches"][number], values: PathValues) => {
    walk.switches.push(found);
    if (found.table !== null) walk.data.push(found.table);
    const chosen = values.fork();
    for (const to of new Set(found.targets)) jump(found.from, to, chosen);
  };

  while (queue.length > 0) {
    const { position: first, values: shared } = queue.pop()!;
    if (reached.has(first)) {
      join(first);
      continue;
    }
    const values = shared.fork();
    let position: number | null = first;
    let afterImport: number | null = null; // where the last call of an import on this path ends
    while (position !== null && !reached.has(position)) {
      const limit = pieceOf(position)?.end;
      if (limit === undefined) {
        // It goes on in the next function. After the call of an import and only padding, the compiler knew that the import never returns.
        if (afterImport !== null && isStartInFile(position) && skipPadding(code, afterImport, position) === position) paddings.push({ start: afterImport, end: position });
        else walk.canReturn = true;
        break;
      }
      const block = code.block(position);
      position = null;
      for (const instruction of block) {
        const { offset, size, flow, memory: slot } = instruction;
        if (reached.has(offset)) break;
        if (offset >= limit) {
          position = offset;
          break;
        }
        if (flow.kind === "invalid") {
          walk.invalid.push(offset);
          walk.canReturn = true;
          break;
        }
        reached.set(offset, size);
        // It goes to another stack, and what runs there can come back to the caller, as `runtime.mcall` of Go does.
        if (instruction.operation.kind === "load" && instruction.operation.to === RSP) walk.canReturn = true;
        if (slot !== null && code.isData(slot)) walk.data.push(slot);
        if (instruction.operation.kind === "address" && instruction.operation.of.base === null) numbers.set(instruction.operation.of.displacement, offset);
        const place = slot ?? indexedReference(instruction, code, memory);
        if (place !== null) refer(offset, place);
        const number = numberReference(instruction, code, memory);
        if (number !== null && number !== place) refer(offset, number);
        if (number === null) {
          const other = numberIn(instruction, memory);
          const to = other === null || other === place || code.isData(other) ? null : code.positionOf(other);
          if (to !== null) walk.codeNumbers.push({ from: offset, to });
        }
        const computed = number ?? (instruction.operation.kind === "address" ? place : null);
        if (computed !== null && !code.isData(computed)) walk.codeReferences.push(code.positionOf(computed)!);
        if (flow.kind === "conditionalJump" && flow.to !== null) {
          const taken = values.fork();
          taken.choose(instruction, true, code.addressOf(offset + size));
          jump(offset, flow.to, taken);
          values.choose(instruction, false, flow.to);
        } else if (flow.kind === "call") {
          walk.exits.push({ kind: "call", from: offset, to: flow.to, slot: flow.to === null ? slot : null });
          if (flow.to !== null) refer(offset, flow.to);
          const called = importOf(instruction);
          const mainAt = findMain(called, values);
          const { main } = walk;
          if (called && mainAt !== null && !walk.codeReferences.includes(mainAt)) {
            walk.codeReferences.push(mainAt);
            refer(numbers.get(main!) ?? offset, main!);
          }
          if (neverReturns(instruction)) break;
          if (called && !isToldToReturn(instruction)) afterImport = offset + size;
        } else if (flow.kind === "jump") {
          findMain(null, values);
          const known = knownTarget(instruction, code, values);
          const told = flow.to === null ? toldTargets(offset) : null;
          if (told) choose({ from: offset, ...told, size: "told", first: null, otherwise: null }, values);
          else if (flow.to !== null) jump(offset, flow.to, values.fork());
          else if (known !== null) jump(offset, known, values.fork());
          else if (slot !== null) walk.exits.push({ kind: "jump", from: offset, to: null, slot });
          else {
            const table = findJumpTable(instruction, values, memory);
            const targets = table && targetsOf(table);
            if (table?.bytes) walk.data.push(table.bytes);
            if (targets) choose({ from: offset, table: table.address, size: table.limit.kind === "exact" ? "checked" : "inferred", targets, first: firstValue(table, targets.length), otherwise: table.otherwise }, values);
            else {
              walk.computedJumps.push(offset);
              walk.canReturn = true;
            }
          }
        } else if (flow.kind === "return") walk.canReturn = true;
        values.apply(instruction);
        // The decoder gives a long block in parts.
        if (instruction === block.at(-1) && (flow.kind === "next" || flow.kind === "call" || flow.kind === "conditionalJump")) position = offset + size;
      }
    }
  }

  walk.references = Uint32Array.from(references);
  const sorted = [...reached].sort(([a], [b]) => a - b);
  for (const piece of pieces) {
    let last: Piece | undefined;
    for (const [position, size] of sorted) {
      if (position < piece.start || position >= piece.end) continue;
      if (last && position <= last.end) last.end = Math.max(last.end, position + size);
      else walk.ranges.push(last = { start: position, end: position + size });
    }
  }
  return walk;
}

/** The code that a jump to a register reaches, when the function gave a fixed address to the register, as in `mov eax, 0x401000; jmp rax`. */
function knownTarget({ operation }: Instruction, code: Code, values: PathValues): Address | null {
  if (operation.kind !== "jumpToRegister") return null;
  const value = values.register(operation.register);
  return value.kind === "address" && !code.isData(value.at) ? value.at : null;
}
