import type { Instruction, Register } from "../../decoder/index.ts";
import type { CallRegisters } from "../code/callRegisters.ts";

const SOURCE = /^\S+\.(?:[ch]|cc|cpp|cxx|hh|hpp|hxx|inc|rs|go)$/;
/** Such as `/build/` and `D:\build\`. */
const FROM_ROOT = /^(?:\/|[a-z]:[\\/])/i;
/** No source has more lines. */
const MAX_LINE = 1_000_000n;

export const isSource = (text: string) => SOURCE.test(text);

/** The path of a source has the folder where somebody built the program. Debian and others use another one each time. */
export const textWithoutBuild = (text: string) => (FROM_ROOT.test(text) && isSource(text) ? text.slice(Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\")) + 1) : text);

/**
 * Finds the numbers that are only a line of the source, which change with any line before it.
 * `assert`, the errors of OpenSSL and many others pass `__FILE__, __LINE__`, and some put `__func__` between the two.
 */
export class SourceLines {
  private readonly values = new Map<Register, { text: string } | { number: bigint; index: number }>();

  constructor(private readonly calls: CallRegisters) {}

  /** The instruction that has the line, when this one is a call with it. `text`: the text whose address this one takes. */
  read(index: number, { operation, flow, writes, memory }: Instruction, text: string | null): number | null {
    if (flow.kind === "next") {
      const copied = operation.kind === "copy" ? this.values.get(operation.from) : undefined;
      for (const register of this.values.keys()) if (writes & (1 << register)) this.values.delete(register);
      if (operation.kind === "copy" && copied) this.values.set(operation.to, copied);
      if (operation.kind !== "address") return null;
      const { base, index: scaled, displacement } = operation.of;
      if (text !== null || memory !== null) this.values.set(operation.to, { text: text ?? "" }); // a name can be too short for a text
      else if (base === null && scaled === null) this.values.set(operation.to, { number: displacement, index });
      return null;
    }
    if (flow.kind === "conditionalJump") return null;
    const found = flow.kind === "call" || flow.kind === "jump" ? this.find() : null;
    // The compiler keeps a path that it uses many times in one of the other registers.
    for (const register of this.calls.changedByCalls) this.values.delete(register);
    return found;
  }

  private find(): number | null {
    let isAfterSource = false;
    for (const register of this.calls.arguments) {
      const value = this.values.get(register);
      if (value && "text" in value) isAfterSource ||= isSource(value.text);
      else if (isAfterSource) return value && value.number > 0n && value.number < MAX_LINE ? value.index : null;
    }
    return null;
  }
}
