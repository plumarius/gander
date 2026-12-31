import type { Address } from "../../shared/index.ts";
import { BadData } from "../badData.ts";
import { readGuardedCode } from "../guardedCode.ts";
import type { GuardedCode } from "../image/codeExtent.ts";
import type { CallFrame, UnwindInfo } from "../image/unwindInfo.ts";
import { leftInEpilogue } from "./epilogue.ts";
import type { PeFile } from "./peFile.ts";
import { type CodeEntry, readCodeEntries, readUnwindRecord, type UnwindRecord } from "./unwindRecords.ts";

/** From the numbers of the processor to those of DWARF: rax, rcx, rdx, rbx, rsp, rbp, rsi, rdi, and r8 to r15. */
const DWARF = [0, 2, 1, 3, 7, 6, 4, 5, 8, 9, 10, 11, 12, 13, 14, 15];
const RSP = 7;
const RETURN_REGISTER = 16;
/** A damaged file can have a circle. */
const MAX_PARENTS = 32;
/** A table of GCC starts with this: its distances are from the start of the function. */
const FROM_FUNCTION = 0xff;

/** One function, or a part of one that is not next to the rest. `partOf`: the start of its function. */
export interface CodePiece { start: Address; size: bigint; partOf: Address | null }

/** The rules of `.pdata`. Only where the stack is: gander does not go up the stack of a process of Windows, so the frames do not say where the registers are. */
export class CodeRules implements UnwindInfo {
  /** In order of address, without the ones that gander cannot read. */
  private readonly entries: readonly (CodeEntry & { root: number; handlerData: number | null })[];

  constructor(private readonly file: PeFile) {
    const all = readCodeEntries(file);
    let damaged = 0;
    this.entries = all.flatMap((entry) => {
      try {
        const chain = this.chainOf(entry);
        return [{ ...entry, root: chain.at(-1)!.entry.start, handlerData: chain[0]!.record.handlerData }];
      } catch (error) {
        if (!(error instanceof BadData)) throw error;
        damaged++;
        return [];
      }
    });
    if (damaged > 0) file.diagnostics.push({ part: "unwind records", problem: `gander cannot read ${damaged} of ${all.length}` });
  }

  /** The compiler gives several entries to a function that keeps some registers later. Those that are next to each other are one piece. */
  get pieces(): CodePiece[] {
    const found: { start: number; end: number; root: number }[] = [];
    for (const { start, end, root } of this.entries) {
      const last = found.at(-1);
      if (last && last.root === root && last.end === start) last.end = end;
      else found.push({ start, end, root });
    }
    return found.map(({ start, end, root }) => ({ start: this.file.addressOf(start), size: BigInt(end - start), partOf: root === start ? null : this.file.addressOf(root) }));
  }

  /** The calls that can throw in code of GCC. gander does not read the tables of the other compilers. */
  get guardedCode(): GuardedCode[] {
    const found: GuardedCode[] = [];
    // In a good file each table has its own bytes. In a prepared one, all the entries could read the same large one.
    let left = this.file.bytes.length;
    for (const { start, end, handlerData } of this.entries) {
      if (left <= 0) break;
      if (handlerData === null || this.file.u8(handlerData) !== FROM_FUNCTION) continue;
      const [first, last] = [this.file.addressOf(start), this.file.addressOf(end)];
      const cursor = this.file.cursorAt(handlerData);
      const from = cursor.offset;
      try {
        const guarded = readGuardedCode(cursor, first);
        // The data of another compiler can start with the same byte.
        if (guarded.every((each) => [each.start, each.start + each.size, each.landingPad].every((at) => at >= first && at <= last))) found.push(...guarded);
      } catch (error) {
        if (!(error instanceof BadData)) throw error;
      }
      left -= cursor.offset - from;
    }
    return found;
  }

  frameAt(at: bigint): CallFrame | null {
    const entry = this.find(at);
    if (!entry) return null;
    const rva = this.file.rvaOf(at)!;
    try {
      const left = leftInEpilogue(this.file, rva, (to) => to === entry.root || this.findRva(to)?.root !== entry.root);
      return left === null ? this.inBody(entry, rva) : frameFrom(RSP, left);
    } catch (error) {
      if (!(error instanceof BadData)) throw error;
      return null; // the file does not have the code there
    }
  }

  entryAt(at: bigint): CodePiece | null {
    const entry = this.find(at);
    return entry && { start: this.file.addressOf(entry.start), size: BigInt(entry.end - entry.start), partOf: entry.root === entry.start ? null : this.file.addressOf(entry.root) };
  }

  private inBody(entry: CodeEntry, rva: number): CallFrame {
    let height = 8; // the address to return to
    let frame = null as CallFrame | null;
    for (const [i, { record }] of this.chainOf(entry).entries().toArray().reverse()) {
      for (const step of record.steps) {
        if (i === 0 && step.after > rva - entry.start) continue; // it did not run yet
        if (step.kind === "grow") height += step.size;
        else frame = frameFrom(DWARF[record.frame.register]!, height - record.frame.offset);
      }
    }
    return frame ?? frameFrom(RSP, height);
  }

  /** The record of an entry, and then those that it continues. */
  private chainOf(entry: CodeEntry): { entry: CodeEntry; record: UnwindRecord }[] {
    const chain = [{ entry, record: readUnwindRecord(this.file, entry.info) }];
    for (let parent = chain[0]!.record.parent; parent; parent = chain.at(-1)!.record.parent) {
      if (chain.length > MAX_PARENTS) throw new BadData();
      chain.push({ entry: parent, record: readUnwindRecord(this.file, parent.info) });
    }
    return chain;
  }

  private find(at: bigint) {
    const rva = this.file.rvaOf(at);
    return rva === null ? null : this.findRva(rva);
  }

  private findRva(rva: number): (CodeEntry & { root: number }) | null {
    let [low, high] = [0, this.entries.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.entries[middle]!.start <= rva) low = middle + 1;
      else high = middle;
    }
    const entry = this.entries[low - 1];
    return entry && rva < entry.end ? entry : null;
  }
}

const frameFrom = (register: number, offset: number): CallFrame =>
  ({ frameAddress: { register, offset: BigInt(offset) }, registers: new Map(), returnRegister: RETURN_REGISTER, isSignalReturn: false, argumentsSize: 0n });
