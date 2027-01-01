import { hex } from "../../shared/index.ts";
import { systemCallNumber } from "../debugging/systemCalls.ts";
import { nearNames } from "../nearNames.ts";
import type { OpenImage } from "../openImage.ts";
import type { ProgramFile } from "./emulatedFile.ts";
import { looksForFunctions } from "./listsOfLibc.ts";
import { isPathCall } from "./pathCalls.ts";
import { functionsGiven, functionsNamed } from "./hooks.ts";

/** Reads `getppid=5`: what an import, a function of the file or a system call gives back, without running it. `files`: the program and its libraries, which import and give functions too. */
export function parseResult(open: OpenImage, text: string, files: readonly ProgramFile[] = []): { name: string; value: bigint } | { problem: string } {
  const [, name, value] = /^([^=]+)=(-?\d+|0x[0-9a-f]+)$/i.exec(text) ?? [];
  if (name === undefined) return { problem: `${text} is not a result. It can be getppid=5` };
  const images = [open, ...files.map((file) => file.open)].map(({ image }) => image);
  const all = images.flatMap(({ imports }) => imports).filter((entry) => entry.name === name || entry.sourceName === name);
  const imports = [...new Map(all.map((entry) => [entry.name, entry])).values()];
  const functions = [...functionsNamed(open, [name]).keys()];
  if (imports.length > 1) return { problem: `${name} can be ${imports.map((entry) => entry.name).join(", ")}` };
  if (functions.length > 1) return { problem: `${name} can be ${functions.map(hex).join(", ")}` };
  if (imports[0]?.kind === "data") return { problem: `${name} is data and not a function, so it gives nothing back` };
  const isKnown = imports.length + functions.length > 0 || looksForFunctions(images);
  if (!isKnown && !files.some((file) => functionsGiven(file.open, new Set([name])).length > 0) && (open.image.platform.system === "windows" ? !isPathCall(name) : systemCallNumber(name) === null)) return { problem: `there is no function or system call ${name}. ${nearNames(open.names, name)}` };
  return { name: imports[0]?.name ?? name, value: BigInt(value!) };
}
