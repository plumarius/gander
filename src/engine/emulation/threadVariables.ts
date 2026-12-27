import { hex } from "../../shared/index.ts";
import type { EmulatedFile } from "./emulatedFile.ts";
import { MAX_THREAD_DATA, THREAD_SIZE } from "./layout.ts";

/** The type of a symbol of ELF for a thread variable, and the section of one that is in another file. */
const THREAD_VARIABLE = 6, UNDEFINED = 0;

export interface ThreadVariable { file: EmulatedFile; name: string; address: bigint; size: number }

/** The variable of the thread at an address of the emulated program. null: the file does not say its name. */
export function threadVariableAt(files: readonly EmulatedFile[], at: bigint): ThreadVariable | null {
  const file = files.find(({ open, threadStart }) => threadStart !== null && at >= threadStart && at < threadStart + open.image.threadData!.size);
  if (!file) return null;
  const { details } = file.open.image;
  const offset = at - file.threadStart!;
  const symbol = details.elf.otherSymbols.find(({ type, section, value, size }) => type === THREAD_VARIABLE && section !== UNDEFINED && offset >= value && offset < value + size);
  return symbol ? { file, name: symbol.name, address: file.threadStart! + symbol.value, size: Number(symbol.size) } : null;
}

/** `thread-0x38`: a place in the memory of the thread that has no name. `thread`: where it is. null: the address is not of the thread. */
export function threadText(at: bigint, thread: bigint): string | null {
  if (at < thread - MAX_THREAD_DATA || at >= thread + THREAD_SIZE) return null;
  const offset = at - thread;
  return offset === 0n ? "thread" : `thread${offset < 0n ? "-" : "+"}${hex(offset < 0n ? -offset : offset)}`;
}
