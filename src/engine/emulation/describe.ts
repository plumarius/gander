import { type Address, address, hex } from "../../shared/index.ts";
import { describePointer, placedText } from "../listing/reference.ts";
import type { OpenImage } from "../openImage.ts";
import type { EmulatedFile } from "./emulatedFile.ts";
import type { Emulation } from "./emulation.ts";
import { readInteger } from "../run/integers.ts";
import { argumentIndex, GOROUTINE, GOROUTINE_SIZE, HEAP, importIndex, isInLibc, RETURN, STACK, STACK_SIZE, THREAD } from "./layout.ts";
import { boundsText } from "./bounds.ts";
import { systemCallOf } from "./systemCall.ts";
import { readText } from "./programText.ts";
import { threadText, threadVariableAt } from "./threadVariables.ts";

/** Of a text that the program gives to the system. */
const MAX_TEXT = 200;

/** What another file than the one of the function has is `libz.so.1:inflate`. */
export const nameIn = (open: OpenImage, file: EmulatedFile, text: string) => (file.open === open ? text : `${file.name}:${text}`);

/** What a number means when it is an address: `main+0x12`, `argument 1+0x4` or `stack`. null: it is only a number. */
export function meaningOf(open: OpenImage, emulation: Emulation, value: bigint): string | null {
  const found = emulation.fileAt(value);
  if (found) {
    const { file, at } = found;
    const start = file.open.functions.partOf(at);
    return nameIn(open, file, start === null ? placedText(describePointer(file.open, at)) : `${file.open.names.ofFunction(start)}${offsetText(at - start)}`);
  }
  const given = emulation.memory.find(({ index }) => index === argumentIndex(value));
  if (given) return `${given.name(`argument ${given.argument + 1}`)}${offsetText(value - given.at)}`;
  if (value === RETURN) return "the caller";
  if (isInLibc(value)) return "libc";
  if (value >= STACK && value < STACK + STACK_SIZE) return "stack";
  const variable = threadVariableAt(emulation.files, value);
  if (variable) return nameIn(open, variable.file, `${variable.name}${offsetText(value - variable.address)}`);
  const ofThread = threadText(value);
  if (ofThread !== null) return ofThread;
  if (value >= HEAP && value < THREAD) return "malloc";
  if (value >= GOROUTINE && value < GOROUTINE + GOROUTINE_SIZE) return `goroutine${offsetText(value - GOROUTINE)}`;
  const index = importIndex(address(value));
  return index === null ? null : `import ${emulation.imports[index]?.sourceName ?? "?"}`;
}

/** A small number is more often a member of a struct at 0. */
const SMALLEST_ADDRESS = 0x1000n;

const NEEDS_ADDRESS = new Set(["stack", "malloc", "libc"]);

/** A number, and what it means. The name of something is enough, but a place in the stack, of malloc or of libc needs its address. */
export function addressText(open: OpenImage, emulation: Emulation, value: bigint): string {
  const meaning = meaningOf(open, emulation, value);
  return meaning === null ? hex(value) : NEEDS_ADDRESS.has(meaning) ? `${hex(value)} (${meaning})` : meaning;
}

export const offsetText = (offset: bigint) => (offset === 0n ? "" : offset < 0n ? `-${hex(-offset)}` : `+${hex(offset)}`);

/** The instruction where the function is, or the call to the import that stopped it, in the memory of the program. null: it is not in a file. */
export async function findPlace(emulation: Emulation, at: bigint, stack: bigint): Promise<Address | null> {
  const isCalled = importIndex(address(at)) !== null || ((emulation.stop.kind === "import" || "by" in emulation.stop) && emulation.replaced.has(address(at)));
  if (!isCalled) return emulation.fileAt(at) && address(at);
  const found = emulation.fileAt(await readInteger(emulation.target, address(stack)));
  if (!found) return null;
  const { file, at: next } = found;
  const { functions, code } = file.open;
  const start = functions.startOf(address(next - 1n)); // a call can be the last instruction
  const entry = start === null ? null : functions.at(start);
  const call = entry?.kind === "code" ? entry.calls.find(({ from }) => from + BigInt(code.block(code.positionOf(from)!)[0]!.size) === next) : undefined;
  return file.toProgram(call?.from ?? next);
}

/** A number of the user is not an address, because the image is in another place. Then this says how to give what the file has there. */
function addressOfFile(open: OpenImage, emulation: Emulation, value: Address): string {
  if (open.image.fixedAddress || value < SMALLEST_ADDRESS || emulation.toImage(value) !== null || open.memory.mappingOf(value) === null) return "";
  const section = open.image.sections.find(({ address: start, size }) => start !== null && value >= start && value < start + size);
  return section ? `, because it is only a number. To give the address, use ${section.name}+${hex(value - section.address!)}` : "";
}

/** `at`: where it stopped, as `findPlace` gives it. */
export async function stopText(open: OpenImage, emulation: Emulation, at: Address | null): Promise<string> {
  const { stop } = emulation;
  const text = (value: bigint) => addressText(open, emulation, value);
  const who = "by" in stop && stop.by ? stop.by : "it";
  switch (stop.kind) {
    case "returned": return "it returned";
    case "import": return stop.how === "call" ? `${who} calls the import ${stop.import.sourceName}` : `${who} uses the import ${stop.import.sourceName}`;
    case "badAccess": return stop.how === "execute" ? `it jumps to ${text(stop.address)}, which has no code` : `${who} ${stop.how}s ${text(stop.address)}, ${(await boundsText(emulation, stop.address)) ?? `and it cannot${addressOfFile(open, emulation, stop.address)}`}`;
    case "badFree": return `${who} gets ${text(stop.address)}, ${(await emulation.target.emulator.blockAt(stop.address))?.at === stop.address ? "which is free already" : "which malloc did not give"}`;
    case "outOfMemory": return `${who} uses more memory than the emulator gives`;
    case "division": return `${who} divides by zero, or the result does not fit`;
    case "interrupted": return "it was stopped while it ran";
    case "systemCall": return `${who} calls ${await systemCallText(open, emulation)} of the system`;
    case "notInstruction": case "notSupported": {
      const found = at === null ? null : emulation.fileAt(at);
      const position = found?.file.open.code.positionOf(found.at) ?? null;
      const flow = position === null ? undefined : found!.file.open.code.block(position)[0]?.flow.kind;
      return flow === undefined || flow === "invalid" ? "there is no instruction here" : flow === "stop" ? "it stops itself" : "the emulator does not know this instruction";
    }
    case "step": case "breakpoint": return "it is paused";
    case "signal": case "exited": case "killed": case "exec": case "entersSystem": case "leavesSystem": case "writes": case "badUse": return stop.kind; // only a process has these
  }
}

/** `open("flag.txt", 0x0, 0x0)`: the system call with the arguments that its function in libc has, or with three when nobody knows it. */
async function systemCallText(open: OpenImage, emulation: Emulation): Promise<string> {
  const { name, values } = systemCallOf(await emulation.target.registers());
  const known = open.libc?.functions.find((entry) => entry.name === name)?.parameters?.length;
  const texts = values.slice(0, known).map(async (value) => {
    const text = await readText(emulation.target, value, MAX_TEXT); // most numbers are not an address
    return text === null ? addressText(open, emulation, value) : JSON.stringify(text);
  });
  return `${name}(${(await Promise.all(texts)).join(", ")})`;
}
