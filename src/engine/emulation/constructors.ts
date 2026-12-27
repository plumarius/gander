import type { Address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";
import { integerBytes } from "../run/integers.ts";
import { stopText } from "./describe.ts";
import type { EmulatedFile } from "./emulatedFile.ts";
import type { Emulation } from "./emulation.ts";
import { runStart } from "./systemStart.ts";

/** One that could not finish, such as one that needs another library. The program is as if it never ran. `at`: in the memory of the program. */
export interface FailedConstructor { at: Address; why: string }

/** How long one can take, and all of them. */
const SECONDS = 5, ALL_SECONDS = 30;
/** They get the arguments and the environment of the program, and here there are none. */
const ARGUMENTS = ["rdi", "rsi", "rdx"];

/** Runs what the system would run before `start`, because the functions of the program can need the variables that it fills. */
export async function runConstructors(open: OpenImage, emulation: Emulation, start: Address): Promise<FailedConstructor[]> {
  const [program] = emulation.files;
  if (start !== program!.open.image.entry && (await runStart(emulation, program!))) return [];
  const failed: FailedConstructor[] = [];
  const end = performance.now() + ALL_SECONDS * 1000;
  for (const file of afterTheirLibraries(emulation.files)) {
    const { constructors, entry } = file.open.image;
    if (file.open === open && (start === entry || constructors.includes(start))) continue;
    for (const inFile of constructors) {
      const { steps } = emulation;
      const at = file.toProgram(inFile);
      await emulation.prepare(at, new Map(ARGUMENTS.map((name) => [name, integerBytes(0n)])));
      await emulation.run(Math.min(SECONDS, Math.max(0, end - performance.now()) / 1000));
      emulation.isInterrupted = false;
      if (emulation.stop.kind === "returned") continue;
      failed.push({ at, why: await stopText(open, emulation, null) });
      await emulation.goBackTo(steps);
    }
  }
  return failed;
}

/** Each file after the ones that it needs, which have to be ready before it. */
function afterTheirLibraries(files: readonly EmulatedFile[]): Set<EmulatedFile> {
  const byName = new Map(files.map((file) => [file.name, file]));
  const seen = new Set<EmulatedFile>();
  const ordered = new Set<EmulatedFile>();
  const add = (file: EmulatedFile) => {
    if (seen.has(file)) return; // two libraries can need each other
    seen.add(file);
    for (const name of file.open.image.details.elf.needed) {
      const library = byName.get(name);
      if (library) add(library);
    }
    ordered.add(file);
  };
  files.forEach(add);
  return ordered;
}
