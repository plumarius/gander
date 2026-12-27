import { elfOf, type Image } from "../../loaders/index.ts";
import { hex } from "../../shared/index.ts";
import { MAX_THREAD_DATA, THREAD, THREAD_SIZE } from "./layout.ts";

/** The type of a symbol of ELF for a thread variable, and the section of one that is in another file. */
const THREAD_VARIABLE = 6, UNDEFINED = 0;

export interface ThreadVariable { name: string; address: bigint; size: number }

/** The variable of the thread at an address of the emulated program. null: the file does not say its name. */
export function threadVariableAt(image: Image, at: bigint): ThreadVariable | null {
  const { threadData } = image;
  if (!threadData) return null;
  const start = THREAD - threadData.distance;
  const offset = at - start;
  const symbol = elfOf(image)?.otherSymbols.find(({ type, section, value, size }) => type === THREAD_VARIABLE && section !== UNDEFINED && offset >= value && offset < value + size);
  return symbol ? { name: symbol.name, address: start + symbol.value, size: Number(symbol.size) } : null;
}

/** `errno`, or `thread-0x38` when nobody knows the name. null: the address is not of the thread. */
export function threadText(image: Image, at: bigint): string | null {
  if (at < THREAD - MAX_THREAD_DATA || at >= THREAD + THREAD_SIZE) return null;
  const variable = threadVariableAt(image, at);
  const [name, offset] = variable ? [variable.name, at - variable.address] : ["thread", at - THREAD];
  return offset === 0n ? name : `${name}${offset < 0n ? "-" : "+"}${hex(offset < 0n ? -offset : offset)}`;
}
