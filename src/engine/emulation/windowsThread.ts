import type { Target } from "../../debugger/index.ts";
import { peOf } from "../../loaders/index.ts";
import { address } from "../../shared/index.ts";
import { integerBytes } from "../run/integers.ts";
import type { EmulatedFile } from "./emulatedFile.ts";
import { MAX_THREAD_DATA, STACK, STACK_SIZE, WINDOWS_PROCESS, WINDOWS_THREAD, WINDOWS_THREAD_SIZE, WINDOWS_VARIABLES } from "./layout.ts";
import type { Placed } from "./loadProgram.ts";

/** Where the code finds each thing, from the start of the TEB. A program reads the limits of the stack and the place of its thread variables without a call. */
const Teb = { stackEnd: 0x08n, stackStart: 0x10n, self: 0x30n, processId: 0x40n, threadId: 0x48n, variables: 0x58n, process: 0x60n };
const PEB_IMAGE = 0x10n;
/** They are multiples of 4, as those of Windows. */
const PROCESS_ID = 4n, THREAD_ID = 8n;
const WORD = 8;
const DATA = { read: true, write: true, execute: false };
/** The most that a compiler asks for. */
const ALIGNMENT = 0x1000;

/** Adds what Windows keeps about the thread and the process, with zeros for what gander does not know, and a copy of the thread variables of each file. */
export async function addWindowsThread(target: Target, images: ReadonlyMap<EmulatedFile, Placed>): Promise<boolean> {
  const [program] = images.keys();
  const values: [bigint, bigint][] = [
    [Teb.stackEnd, STACK + STACK_SIZE], [Teb.stackStart, STACK], [Teb.self, WINDOWS_THREAD], [Teb.processId, PROCESS_ID], [Teb.threadId, THREAD_ID],
    [Teb.variables, WINDOWS_VARIABLES], [Teb.process, WINDOWS_PROCESS], [WINDOWS_PROCESS - WINDOWS_THREAD + PEB_IMAGE, program!.start],
  ];
  const variables = copyVariables(images);
  const areMapped = await Promise.all([target.emulator.map(address(WINDOWS_THREAD), WINDOWS_THREAD_SIZE, DATA), target.emulator.map(address(WINDOWS_VARIABLES), BigInt(variables.length), DATA)]);
  await Promise.all([
    ...values.map(([offset, value]) => target.write(address(WINDOWS_THREAD + offset), integerBytes(value))),
    target.write(address(WINDOWS_VARIABLES), variables), target.setRegister("gs_base", integerBytes(WINDOWS_THREAD)),
  ]);
  return areMapped.every(Boolean);
}

/** Gives a number to each file with thread variables, and makes the list with where the ones of each number are, and then the variables. */
function copyVariables(images: ReadonlyMap<EmulatedFile, Placed>): Uint8Array {
  const list = Buffer.alloc(ALIGNMENT);
  const parts: Uint8Array[] = [list];
  let [used, count] = [ALIGNMENT, 0];
  for (const [file, placed] of images) {
    const data = peOf(file.open.image)?.threadData;
    if (!data || data.size + data.zeros > MAX_THREAD_DATA || count === ALIGNMENT / WORD) continue;
    const copy = new Uint8Array(Math.max(1, Math.ceil((data.size + data.zeros) / ALIGNMENT)) * ALIGNMENT);
    copy.set(placed.read(data.start, data.size));
    file.windowsVariables = { at: address(WINDOWS_VARIABLES + BigInt(used)), size: BigInt(data.size + data.zeros) };
    list.writeBigUInt64LE(file.windowsVariables.at, count * WORD);
    placed.writeBytes(data.index, Uint8Array.of(...integerBytes(BigInt(count)).subarray(0, 4)));
    parts.push(copy);
    used += copy.length;
    count++;
  }
  return Buffer.concat(parts);
}
