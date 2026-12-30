import type { InstructionText } from "../../decoder/index.ts";
import { type Address, address, hex } from "../../shared/index.ts";
import { describePointer, placedText } from "../listing/reference.ts";
import type { OpenImage } from "../openImage.ts";
import type { EmulatedFile } from "./emulatedFile.ts";
import type { Emulation } from "./emulation.ts";
import type { Call } from "../discovery/function.ts";
import { integerOf, readInteger } from "../run/integers.ts";
import { argumentIndex, askedIndex, BREAK, BREAK_SIZE, GOROUTINE, GOROUTINE_SIZE, HEAP, importIndex, isInLibc, RETURN, STACK, STACK_SIZE, START, START_SIZE, THREAD, WINDOWS_PROCESS, WINDOWS_THREAD, WINDOWS_THREAD_SIZE, WINDOWS_VARIABLES } from "./layout.ts";
import { boundsText } from "./bounds.ts";
import { systemCallOf } from "./systemCall.ts";
import { readText } from "./programText.ts";
import { thrownText } from "./thrown.ts";
import { threadText, threadVariableAt } from "./threadVariables.ts";

/** The functions that a `throw` of C++ calls. */
const THROWS = /^__cxa_(re)?throw$/;
/** The code that looks for the `catch` needs less. */
const MAX_THROW_STACK = 0x4000;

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
  const ofThread = threadText(value, emulation.files[0]!.thread);
  if (ofThread !== null) return ofThread;
  if (value >= BREAK && value < BREAK + BREAK_SIZE) return "brk";
  if (value >= HEAP && value < THREAD) return "malloc";
  if (value >= WINDOWS_VARIABLES && value < START) return `thread variables${offsetText(value - WINDOWS_VARIABLES)}`;
  if (value >= WINDOWS_PROCESS && value < WINDOWS_THREAD + WINDOWS_THREAD_SIZE) return `PEB${offsetText(value - WINDOWS_PROCESS)}`;
  if (value >= WINDOWS_THREAD && value < WINDOWS_PROCESS) return `TEB${offsetText(value - WINDOWS_THREAD)}`;
  if (value >= START && value < START + START_SIZE) return "what the system gives to main";
  if (value >= GOROUTINE && value < GOROUTINE + GOROUTINE_SIZE) return `goroutine${offsetText(value - GOROUTINE)}`;
  const index = importIndex(address(value));
  return index === null ? null : `import ${emulation.imports[index]?.sourceName ?? "?"}`;
}

/** A small number is more often a member of a struct at 0. */
const SMALLEST_ADDRESS = 0x1000n;

const NEEDS_ADDRESS = new Set(["stack", "malloc", "libc", "brk"]);

/** A number, and what it means. The name of something is enough, but a place in the stack, of malloc or of libc needs its address. */
export function addressText(open: OpenImage, emulation: Emulation, value: bigint): string {
  const meaning = meaningOf(open, emulation, value);
  return meaning === null ? hex(value) : NEEDS_ADDRESS.has(meaning) ? `${hex(value)} (${meaning})` : meaning;
}

export const offsetText = (offset: bigint) => (offset === 0n ? "" : offset < 0n ? `-${hex(-offset)}` : `+${hex(offset)}`);

/** The instruction where the function is, or the call to the import that stopped it, or the one that threw an exception, in the memory of the program. null: it is not in a file. */
export async function findPlace(emulation: Emulation, at: bigint, stack: bigint): Promise<Address | null> {
  const thrown = emulation.stop.kind === "threw" ? await findThrow(emulation, stack) : null;
  if (thrown !== null) return thrown;
  const isCalled = importIndex(address(at)) !== null || askedIndex(at) !== null || ((emulation.stop.kind === "import" || "by" in emulation.stop) && emulation.replaced.has(address(at)));
  if (!isCalled) return emulation.fileAt(at) && address(at);
  const found = emulation.fileAt(await readInteger(emulation.target, address(stack)));
  return found && found.file.toProgram(callBefore(found)?.from ?? found.at);
}

/** The call that returns to an address. */
function callBefore({ file, at: next }: { file: EmulatedFile; at: Address }): Call | undefined {
  const { functions, code } = file.open;
  const start = functions.startOf(address(next - 1n)); // a call can be the last instruction
  const entry = start === null ? null : functions.at(start);
  return entry?.kind === "code" ? entry.calls.find(({ from }) => from + BigInt(code.block(code.positionOf(from)!)[0]!.size) === next) : undefined;
}

/** The last call that threw an exception and did not return. The code that looks for the `catch` runs under it. */
async function findThrow({ target, fileAt }: Emulation, stack: bigint): Promise<Address | null> {
  const size = Math.max(0, Math.min(MAX_THROW_STACK, Number(STACK + STACK_SIZE - stack)));
  const bytes = (await target.read(address(stack), size)) ?? new Uint8Array();
  for (let i = 0; i + 8 <= bytes.length; i += 8) {
    const found = fileAt(integerOf(bytes.subarray(i, i + 8)));
    const call = found && callBefore(found);
    if (!call) continue;
    const { names } = found.file.open;
    const name = call.to.kind === "import" ? call.to.import.name : call.to.kind === "function" ? names.at(call.to.address) : null;
    if (name !== null && THROWS.test(name)) return found.file.toProgram(call.from);
  }
  return null;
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
    case "threw": return `it throws ${(await thrownText(emulation.target)) ?? "an exception"}, and does not catch it`;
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
      return flow === undefined || flow === "invalid" ? "there is no instruction here" : flow === "stop" || isFastFail(found!.file.open.code.text(position!)) ? "it stops itself" : "the emulator does not know this instruction";
    }
    case "step": case "breakpoint": return "it is paused";
    case "signal": case "exited": case "killed": case "exec": case "entersSystem": case "leavesSystem": case "writes": case "badUse": return stop.kind; // only a process has these
  }
}

/** `int 0x29`, which ends a program for Windows at once, such as when its canary is not the same. */
const isFastFail = ({ mnemonic, operands }: InstructionText) => mnemonic === "int" && operands === "0x29";

/** `open("flag.txt", 0x0, 0x0)`: the system call with the arguments that its function in libc has, or with three when nobody knows it. */
async function systemCallText(open: OpenImage, emulation: Emulation): Promise<string> {
  const { name, values } = systemCallOf(open, await emulation.target.registers());
  if (values === null) return name;
  const known = open.libraryTypes?.functions.find((entry) => entry.name === name)?.parameters?.length;
  const texts = values.slice(0, known).map(async (value) => {
    const text = await readText(emulation.target, value, MAX_TEXT); // most numbers are not an address
    return text === null ? addressText(open, emulation, value) : JSON.stringify(text);
  });
  return `${name}(${(await Promise.all(texts)).join(", ")})`;
}
