import type { Decoder, Instruction, InstructionText, LoadedCode } from "../../decoder/index.ts";
import { type CodeRange, findCodeRanges, type Image } from "../../loaders/index.ts";
import { type Address, address } from "../../shared/index.ts";
import type { Memory } from "../memory.ts";
import { CALL_REGISTERS, type CallRegisters } from "./callRegisters.ts";

const FUNCTION_ALIGNMENT = 16n;
/** The last byte of the instructions that compilers put between functions: int3, and nop of all sizes. */
const PADDING = new Set([0xcc, 0x90, 0x00]);

interface Region { start: Address; end: bigint; first: number; loaded: LoadedCode; bytes: Uint8Array }

/**
 * All the code of an image. A position counts bytes from the first byte of code, so it is a small
 * number even when the addresses are not. The analysis works with positions.
 */
export class Code {
  readonly size: number;
  /** What the calls of C do in this image. */
  readonly calls: CallRegisters;
  private readonly regions: Region[] = [];
  private readonly ranges: readonly CodeRange[];

  constructor(readonly decoder: Decoder, image: Image, memory: Memory) {
    this.calls = CALL_REGISTERS[image.platform.convention];
    let first = 0;
    for (const { address: start, source, permissions } of image.mappings) {
      if (!permissions.execute || !source) continue;
      const code = memory.readProgram(start, Number(source.size));
      this.regions.push({ start, end: start + source.size, first, loaded: decoder.load(start, code), bytes: code });
      first += code.length;
    }
    this.size = first;
    this.ranges = findCodeRanges(image);
  }

  /** null: there is no code at this address. */
  positionOf(at: Address): number | null {
    for (const { start, end, first } of this.regions) if (at >= start && at < end) return first + Number(at - start);
    return null;
  }

  /** The positions of the addresses that have code. */
  positionsOf(addresses: readonly (Address | null)[]): number[] {
    return addresses.map((at) => (at === null ? null : this.positionOf(at))).filter((position) => position !== null);
  }

  /** The address is outside the code. */
  isData(at: Address): boolean {
    return this.positionOf(at) === null || !this.ranges.some(({ start, end }) => at >= start && at < end);
  }

  /**
   * A number that can be an address of code is probably the start of a function: it is aligned, and
   * has padding before it. The cases of a switch are not like that, and few other numbers are.
   */
  looksLikeFunction(at: Address): boolean {
    if (at % FUNCTION_ALIGNMENT !== 0n || this.isData(at)) return false;
    const { first, bytes } = this.regionOf(this.positionOf(at)!);
    const before = bytes[this.positionOf(at)! - first - 1];
    return before !== undefined && PADDING.has(before); // nothing is before the header of the file
  }

  /** Where the file has instructions, in order. */
  places(): { start: number; end: number }[] {
    return this.ranges.flatMap(({ start, end }) => {
      const first = this.positionOf(start);
      return first === null ? [] : [{ start: first, end: Math.min(first + Number(end - start), this.regionEnd(first)) }];
    }).sort((a, b) => a.start - b.start);
  }

  isAligned(position: number): boolean {
    return this.addressOf(position) % FUNCTION_ALIGNMENT === 0n;
  }

  addressOf(position: number): Address {
    const { start, first } = this.regionOf(position);
    return address(start + BigInt(position - first));
  }

  /** The end of the range of addresses that a position is in. */
  regionEnd(position: number): number {
    const { first, bytes } = this.regionOf(position);
    return first + bytes.length;
  }

  /** Like `LoadedCode.block`, with positions as offsets. */
  block(position: number): Instruction[] {
    const { first, loaded } = this.regionOf(position);
    const instructions = loaded.block(position - first);
    for (const instruction of instructions) instruction.offset += first;
    return instructions;
  }

  text(position: number): InstructionText {
    const { first, loaded } = this.regionOf(position);
    return loaded.text(position - first);
  }

  bytes(position: number, size: number): Uint8Array {
    const { first, bytes } = this.regionOf(position);
    return bytes.subarray(position - first, position - first + size);
  }

  private regionOf(position: number): Region {
    return this.regions.findLast(({ first }) => first <= position)!;
  }
}
