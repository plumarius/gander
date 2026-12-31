import type { Address } from "../../shared/index.ts";
import type { Mapping } from "../image/mapping.ts";
import type { CallFrame, RegisterRule, UnwindInfo } from "../image/unwindInfo.ts";
import { BadData } from "../badData.ts";
import { Cursor } from "../cursor.ts";
import { ElfFile } from "./elfFile.ts";
import { type Instructions, readUnwindRecord, type SharedRecord } from "./unwindRecord.ts";
import { readHeader } from "./header.ts";
import { readSections } from "./sections.ts";
import { readMappings, readSegments } from "./segments.ts";
import { readUnwindTable, type UnwindEntry } from "./unwindTable.ts";

interface State { argumentsSize: bigint; frameAddress: CallFrame["frameAddress"] | null; registers: Map<number, RegisterRule> }

/** The rules of `.eh_frame`, which has one for each instruction. */
export class CallFrames implements UnwindInfo {
  private readonly shared = new Map<number, SharedRecord>();

  /** `entries` are in order of address. */
  private constructor(private readonly file: ElfFile, private readonly mappings: readonly Mapping[], private readonly entries: readonly UnwindEntry[]) {}

  static read(bytes: Uint8Array): CallFrames {
    const file = new ElfFile(bytes);
    const header = readHeader(file);
    const segments = header ? readSegments(file, header) : [];
    const mappings = readMappings(file, segments);
    return new CallFrames(file, mappings, readUnwindTable(file, segments, mappings, header ? readSections(file, header) : []));
  }

  /** From the first page of a file in memory, and its part with the rules. */
  static readLoaded(page: Uint8Array, offset: bigint, part: Uint8Array): CallFrames {
    const bytes = new Uint8Array(Number(offset) + part.length);
    bytes.set(page.subarray(0, bytes.length));
    bytes.set(part, Number(offset));
    return CallFrames.read(bytes);
  }

  frameAt(address: bigint): CallFrame | null {
    return this.readAt(address, (start, { shared, instructions }) => {
      const state: State = { frameAddress: null, registers: new Map(), argumentsSize: 0n };
      this.run(shared.instructions, shared, state, null, 0n);
      const first = new Map(state.registers);
      this.run(instructions, shared, state, first, address - start);
      const { returnRegister, isSignalReturn } = shared;
      return state.frameAddress && { frameAddress: state.frameAddress, registers: state.registers, argumentsSize: state.argumentsSize, returnRegister, isSignalReturn };
    });
  }

  entryAt(address: bigint): ReturnType<UnwindInfo["entryAt"]> {
    return this.readAt(address, (start, { size }) => ({ start, size, partOf: null }));
  }

  /** null: the file has no rules for the address, or they cannot be read. */
  private readAt<Result>(address: bigint, read: (start: Address, record: ReturnType<typeof readUnwindRecord>) => Result): Result | null {
    const entry = this.entries[this.countUpTo(address) - 1];
    if (!entry) return null;
    try {
      const record = readUnwindRecord(this.file, this.mappings, entry.record, this.shared);
      return address < entry.start + record.size ? read(entry.start, record) : null;
    } catch (error) {
      if (!(error instanceof BadData)) throw error;
      return null;
    }
  }

  /** How many entries start at the address or before. */
  private countUpTo(address: bigint): number {
    let low = 0;
    let high = this.entries.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.entries[middle]!.start <= address) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /** Does the instructions until the one for the code after `wanted` bytes. `first`: the rules of the shared record. */
  private run({ start, end }: Instructions, { codeAlignment, dataAlignment }: SharedRecord, state: State, first: ReadonlyMap<number, RegisterRule> | null, wanted: bigint): void {
    const cursor = new Cursor(this.file, start, 0n);
    const remembered: State[] = [];
    let position = 0n;
    const set = (register: number, rule: RegisterRule) => void state.registers.set(register, rule);
    const register = () => Number(cursor.uleb());
    const scaled = () => cursor.uleb() * dataAlignment;
    const scaledSigned = () => cursor.sleb() * dataAlignment;
    const expression = () => cursor.bytes(Number(cursor.uleb()));
    const restore = (name: number) => {
      const rule = first?.get(name);
      if (rule) set(name, rule);
      else state.registers.delete(name);
    };
    const setFrame = (change: Partial<{ register: number; offset: bigint }>) => {
      const { frameAddress } = state;
      const before = frameAddress && "register" in frameAddress ? frameAddress : { register: 0, offset: 0n };
      state.frameAddress = { ...before, ...change };
    };
    while (cursor.offset < end) {
      const code = cursor.u8();
      const low = code & 0x3f;
      // The first three have a number in the same byte.
      switch (code >> 6) {
        case 1: position += BigInt(low) * codeAlignment; break;
        case 2: set(low, { kind: "stored", offset: scaled() }); continue;
        case 3: restore(low); continue;
        default: switch (code) {
          case 0x00: continue; // nothing
          case 0x02: position += BigInt(cursor.u8()) * codeAlignment; break;
          case 0x03: position += cursor.value(0x2) * codeAlignment; break;
          case 0x04: position += BigInt(cursor.u32()) * codeAlignment; break;
          case 0x05: set(register(), { kind: "stored", offset: scaled() }); continue;
          case 0x06: restore(register()); continue;
          case 0x07: set(register(), { kind: "lost" }); continue;
          case 0x08: set(register(), { kind: "same" }); continue;
          case 0x09: set(register(), { kind: "register", register: register() }); continue;
          case 0x0a: remembered.push({ ...state, registers: new Map(state.registers) }); continue;
          case 0x0b: Object.assign(state, remembered.pop() ?? fail()); continue;
          case 0x0c: setFrame({ register: register(), offset: cursor.uleb() }); continue;
          case 0x0d: setFrame({ register: register() }); continue;
          case 0x0e: setFrame({ offset: cursor.uleb() }); continue;
          case 0x0f: state.frameAddress = { expression: expression() }; continue;
          case 0x10: set(register(), { kind: "storedAtExpression", expression: expression() }); continue;
          case 0x11: set(register(), { kind: "stored", offset: scaledSigned() }); continue;
          case 0x12: setFrame({ register: register(), offset: scaledSigned() }); continue;
          case 0x13: setFrame({ offset: scaledSigned() }); continue;
          case 0x14: set(register(), { kind: "computed", offset: scaled() }); continue;
          case 0x15: set(register(), { kind: "computed", offset: scaledSigned() }); continue;
          case 0x16: set(register(), { kind: "expression", expression: expression() }); continue;
          case 0x2e: state.argumentsSize = cursor.uleb(); continue;
          default: fail();
        }
      }
      if (position > wanted) return;
    }
  }
}

function fail(): never {
  throw new BadData();
}
