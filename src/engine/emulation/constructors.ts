import type { Image } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";
import { fileKey } from "../project/libraryFiles.ts";
import { integerBytes } from "../run/integers.ts";
import { registerValue } from "../run/liveValues.ts";
import { stopText } from "./describe.ts";
import type { EmulatedFile } from "./emulatedFile.ts";
import type { Emulation } from "./emulation.ts";
import { runStart } from "./systemStart.ts";

/** What the system runs before the program uses a file. `dllStart`: the entry of a DLL, which gives zero when the DLL cannot be used. The others give nothing. */
interface Initializer { at: Address; kind: "constructor" | "dllStart" }

/**
 * One that failed, such as one that needs another library. The program is as if it never ran. `at`: in the memory of the program.
 * `why`: what to say after its name.
 */
export interface FailedConstructor extends Initializer { why: string }

/** How long one can take, and all of them. The start of the JavaScript of Firefox takes 8 seconds. */
const SECONDS = 20, ALL_SECONDS = 60;
const PROCESS_STARTS = 1n;

/** In order. The callbacks of the thread variables go before the entry of their DLL, which runs the constructors of C++ and `DllMain`. */
function initializersOf({ platform, type, entry, constructors }: Image): Initializer[] {
  const all = constructors.map((at): Initializer => ({ at, kind: "constructor" }));
  return platform.system === "windows" && type === "shared" && entry !== null ? [...all, { at: entry, kind: "dllStart" }] : all;
}

/** On Linux they get the arguments and the environment of the program, and here there are none. On Windows, where the image is and what happens. */
const argumentsFor = (file: EmulatedFile): [string, bigint][] => file.open.image.platform.system === "windows"
  ? [["rcx", file.start], ["rdx", PROCESS_STARTS], ["r8", 0n]]
  : [["rdi", 0n], ["rsi", 0n], ["rdx", 0n]];

/** Runs what the system would run before `start`, because the functions of the program can need the variables that it fills. */
export async function runConstructors(open: OpenImage, emulation: Emulation, start: Address): Promise<FailedConstructor[]> {
  const [program] = emulation.files;
  if (start !== program!.open.image.entry && (await runStart(emulation, program!))) return [];
  const failed: FailedConstructor[] = [];
  const end = performance.now() + ALL_SECONDS * 1000;
  for (const file of afterTheirLibraries(emulation.files)) {
    const { constructors, entry } = file.open.image;
    if (file.open === open && (start === entry || constructors.includes(start))) continue;
    for (const { at: inFile, kind } of initializersOf(file.open.image)) {
      const { steps } = emulation;
      const at = file.toProgram(inFile);
      await emulation.prepare(at, new Map(argumentsFor(file).map(([name, value]) => [name, integerBytes(value)])));
      await emulation.run(Math.min(SECONDS, Math.max(0, end - performance.now()) / 1000));
      emulation.isInterrupted = false;
      const hasReturned = emulation.stop.kind === "returned";
      if (hasReturned && (kind === "constructor" || (await resultOf(emulation)) !== 0n)) continue;
      failed.push({ at, kind, why: hasReturned ? "returned 0, which tells Windows not to load the DLL" : `did not finish: ${await stopText(open, emulation, null)}` });
      await emulation.goBackTo(steps);
    }
  }
  return failed;
}

/** The BOOL that a function gives back. */
const resultOf = async ({ target }: Emulation) => BigInt.asUintN(32, registerValue(await target.registers(), "rax"));

const keyOf = ({ open }: EmulatedFile, name: string) => fileKey(open.image.platform.system, name);

/** Each file after the ones that it needs, which have to be ready before it. */
function afterTheirLibraries(files: readonly EmulatedFile[]): Set<EmulatedFile> {
  const byName = new Map(files.map((file) => [keyOf(file, file.name), file]));
  const seen = new Set<EmulatedFile>();
  const ordered = new Set<EmulatedFile>();
  const add = (file: EmulatedFile) => {
    if (seen.has(file)) return; // two libraries can need each other
    seen.add(file);
    for (const name of file.open.image.libraries) {
      const library = byName.get(keyOf(file, name));
      if (library) add(library);
    }
    ordered.add(file);
  };
  files.forEach(add);
  return ordered;
}
