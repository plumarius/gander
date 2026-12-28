import { nearNames, type OpenImage } from "../../engine/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Problem } from "./command.ts";
import { manyText } from "./manyText.ts";

/** The address that text from the user means: a name, a number or a place such as `main+0x12`. */
export function findAddress({ image, names, memory }: OpenImage, text: string): Address | Problem {
  const found = names.find(text).filter((at) => memory.mappingOf(at));
  if (found.length > 1) return { problem: manyText(names, text, found) };
  // The sections of a core dump are the ranges of the files, also where it has no bytes.
  const isLeftOut = image.type === "core" && names.find(text).some((at) => image.sections.some(({ address, size }) => address !== null && at >= address && at < address + size));
  if (found.length === 0 && isLeftOut) return { problem: `the core dump does not have ${text}. Linux leaves out what is the same in a file, such as the code: look in the file of the program or of the library` };
  return found[0] ?? { problem: `there is nothing at ${text}. ${nearNames(names, text)}` };
}
