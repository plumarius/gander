import { type DiscoveredFunction, type EmulationOptions, type OpenImage, parseResult, parseSetting, ProgramFiles } from "../../engine/index.ts";
import type { Problem, RunOptions } from "./command.ts";
import { findFunctionByText } from "./findFunction.ts";
import { readGiven } from "./givenFiles.ts";

/** A function that runs in the emulator, in the program or in one of its libraries. `opened`: the file that has it, at `path`, which also gives the names of the arguments. */
export interface EmulationStart { opened: OpenImage; path: string; entry: DiscoveredFunction; program: ProgramFiles; setup: EmulationOptions }

/** Finds the function that the user names, and reads what the options say about it. */
export async function readStart(program: OpenImage, name: string, { path, libraries, openLibrary, openOther, input, files: documents, results, settings }: RunOptions): Promise<EmulationStart | Problem> {
  const all = await ProgramFiles.open(path, program, libraries, openLibrary);
  if ("problem" in all) return all;
  const inLibrary = all.find(name);
  if (inLibrary && "problem" in inLibrary) return inLibrary;
  const opened = inLibrary && inLibrary.path !== path ? await openOther(inLibrary.path) : program;
  if ("problem" in opened) return opened;
  // A library can also have a variable with the name.
  const entry = (inLibrary && opened.functions.at(inLibrary.address)) ?? findFunctionByText(program, name);
  if ("problem" in entry) return entry;
  const files = inLibrary ? all.with(inLibrary.path, opened) : all.files;
  const given = readAll(results, (text) => parseResult(opened, text, files));
  if ("problem" in given) return given;
  const set = readAll(settings, (text) => parseSetting(opened, text));
  if ("problem" in set) return set;
  const disk = new Map<string, Uint8Array>();
  for (const text of documents) {
    const one = await readGiven(text);
    if ("problem" in one) return one;
    disk.set(one.path, one.bytes);
  }
  return { opened, path: inLibrary?.path ?? path, entry, program: all, setup: { files, results: new Map(given.map(({ name, value }) => [name, value])), settings: set, input: input === null ? null : await Bun.file(input).bytes(), disk } };
}

/** Reads all of them, or gives the first problem. */
export function readAll<T extends object>(texts: readonly string[], read: (text: string) => T | Problem): T[] | Problem {
  const all: T[] = [];
  for (const text of texts) {
    const one = read(text);
    if ("problem" in one) return one;
    all.push(one);
  }
  return all;
}
