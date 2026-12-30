import { elfOf } from "../../loaders/index.ts";
import { address } from "../../shared/index.ts";
import { integerBytes } from "../run/integers.ts";
import type { EmulatedFile } from "./emulatedFile.ts";
import type { Emulation } from "./emulation.ts";
import { START, START_SIZE } from "./layout.ts";

const SECONDS = 5;
const PAGE = 0x1000n;
/** Where the header of a file says where the ones of its segments are, how large each one is, and how many there are. */
const HEADERS = 32, ENTRY_SIZE = 54, COUNT = 56, HEADER_SIZE = 64;
const DATA = { read: true, write: true, execute: false };
/** The emulator says the same in `/proc/self/exe`. */
const NAME = "/program";
/** The program makes its canary with this. Each run has the same. */
const RANDOM = "gander is random";
/** What the system tells a program, by the numbers of `getauxval`. */
const TOLD = { headers: 3n, headerSize: 4n, headerCount: 5n, pageSize: 6n, entry: 9n, random: 25n, name: 31n };

/**
 * Runs a static program from its first instruction to `main`, as the system does. Its libc prepares there what its functions use, such as the
 * thread, the language and the constructors, and nothing else knows how. false: it did not get to `main`, and the program is as if it never ran.
 */
export async function runStart(emulation: Emulation, file: EmulatedFile): Promise<boolean> {
  const { image, functions, memory } = file.open;
  const { main } = functions;
  const [first, elf] = [file.header, elfOf(image)];
  if (image.entry === null || main === null || first === null || !elf || elf.interpreter || image.libraries.length > 0) return false;
  const { target, steps } = emulation;
  const header = new DataView(Uint8Array.from(memory.read(first, HEADER_SIZE)).buffer);
  const told = {
    headers: file.toProgram(address(first + header.getBigUint64(HEADERS, true))), headerSize: BigInt(header.getUint16(ENTRY_SIZE, true)), headerCount: BigInt(header.getUint16(COUNT, true)),
    pageSize: PAGE, entry: file.toProgram(image.entry),
  };

  if (!(await target.emulator.map(address(START), START_SIZE, DATA))) return false;
  const texts = new TextEncoder().encode(`${RANDOM}${NAME}\0`);
  const random = START + START_SIZE - PAGE;
  const name = random + BigInt(RANDOM.length);
  await target.write(address(random), texts);
  const about = Object.entries({ ...told, random, name }).flatMap(([what, value]) => [TOLD[what as keyof typeof TOLD], value]);
  // One argument, which is its name, no environment, and what the system tells.
  const words = [1n, name, 0n, 0n, ...about, 0n, 0n];
  const stack = random - PAGE;
  await target.write(address(stack), Buffer.concat(words.map(integerBytes)));
  for (const [register, value] of [["rsp", stack], ["rip", told.entry], ["rdx", 0n], ["rbp", 0n]] as const) await target.setRegister(register, integerBytes(value));

  const at = file.toProgram(main);
  await target.setBreakpoint(at, true);
  await emulation.run(SECONDS);
  emulation.isInterrupted = false;
  await target.setBreakpoint(at, false);
  if (emulation.stop.kind !== "breakpoint") {
    await emulation.goBackTo(steps);
    return false;
  }
  await file.moveThread(target);
  // It chose its functions again, now with more facts about the processor, but only the ones of before have our libc.
  for (const { slot, resolver } of image.choices) {
    const found = file.chosen.get(resolver);
    if (found !== undefined) await target.write(file.toProgram(slot), integerBytes(file.toProgram(found)));
  }
  return true;
}
