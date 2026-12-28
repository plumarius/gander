import { elfOf, isThreadVariable, peOf } from "../../loaders/index.ts";
import { address, hex } from "../../shared/index.ts";
import type { EmulatedFile } from "./emulatedFile.ts";
import { MAX_THREAD_DATA, THREAD_SIZE } from "./layout.ts";

export interface ThreadVariable { file: EmulatedFile; name: string; address: bigint; size: number }

/** The variable of the thread at an address of the emulated program. null: the file does not say its name. */
export function threadVariableAt(files: readonly EmulatedFile[], at: bigint): ThreadVariable | null {
  const ofWindows = files.find(({ windowsVariables: own }) => own && at >= own.at && at < own.at + own.size);
  if (ofWindows) return windowsVariableAt(ofWindows, at);
  const file = files.find(({ open, threadStart }) => threadStart !== null && at >= threadStart && at < threadStart + open.image.threadData!.size);
  if (!file) return null;
  const offset = at - file.threadStart!;
  const symbol = elfOf(file.open.image)?.otherSymbols.find(({ type, value, size }) => isThreadVariable({ type }) && offset >= value && offset < value + size);
  return symbol ? { file, name: symbol.name, address: file.threadStart! + symbol.value, size: Number(symbol.size) } : null;
}

/** The names are those of the first values in the file. */
function windowsVariableAt(file: EmulatedFile, at: bigint): ThreadVariable | null {
  const { names, image } = file.open;
  const moved = file.windowsVariables!.at - peOf(image)!.threadData!.start;
  const symbol = names.sizedAt(address(at - moved));
  return symbol && { file, name: names.at(symbol.address)!, address: symbol.address + moved, size: symbol.size };
}

/** `thread-0x38`: a place in the memory of the thread that has no name. `thread`: where it is. null: the address is not of the thread. */
export function threadText(at: bigint, thread: bigint): string | null {
  if (at < thread - MAX_THREAD_DATA || at >= thread + THREAD_SIZE) return null;
  const offset = at - thread;
  return offset === 0n ? "thread" : `thread${offset < 0n ? "-" : "+"}${hex(offset < 0n ? -offset : offset)}`;
}
