import { availableParallelism } from "node:os";
import { type FoundPlace, fuzz, type FuzzArgument, parseFuzzArgument } from "../../engine/index.ts";
import { Item } from "../output.ts";
import type { RunCommand, RunOptions } from "./command.ts";
import { readAll, readStart } from "./emulationStart.ts";
import { FuzzFolder, readSeeds } from "./fuzzFolder.ts";
import { shellWord } from "./shellWord.ts";

const USUAL_SECONDS = 60;
/** The user does other things with the rest of the computer. */
const JOBS = Math.min(8, Math.ceil(availableParallelism() / 2));

/** The file with this name gets the bytes that change. A real file with the name `input` is `./input`. */
const INPUT_FILE = /^([^=\n]+)=input$/;

export const fuzzCommands: Record<string, RunCommand> = {
  fuzz: {
    needs: "emulator",
    summary: "Run one function many times with other bytes, to find those that make it read or write where it should not",
    args: "<function> <argument ...>",
    options: ["seed", "seconds", "set", "returns", "stdin", "file", "libraries"],
    run: async (file, [name, ...texts], options) => {
      const inputFiles = options.files.flatMap((text) => INPUT_FILE.exec(text)?.[1] ?? []);
      // The answer counts the blocks of the libraries, which needs all their functions.
      const start = await readStart(file, name!, { ...options, openLibrary: options.openOther, files: options.files.filter((text) => !INPUT_FILE.test(text)) });
      if ("problem" in start) return start;
      const { opened, entry, setup } = start;
      const given = readAll(texts, (text) => parseFuzzArgument(text, opened.names));
      if ("problem" in given) return given;
      if (given.filter(({ kind }) => kind === "input").length + inputFiles.length !== 1) return { problem: "one argument has to be input, or text, which has a zero after it. Or one file, such as --file photo.png=input. Those are the bytes that change, and size is how many there are" };
      const seeds = await readSeeds(options.seeds);
      if ("problem" in seeds) return seeds;
      const folder = new FuzzFolder(name!);
      const seconds = options.seconds ?? USUAL_SECONDS;
      const result = await fuzz(opened, entry.address, given, { ...setup, inputFile: inputFiles[0], seconds, jobs: JOBS, seeds: [...seeds, ...(await folder.read())], onInput: (input) => folder.addInput(input) });
      if ("problem" in result) return { problem: `${name}: ${result.problem}` };

      const paths = new Map<FoundPlace, { path: string; size: number }>();
      for (const place of result.places) if (!place.isUnfinished) paths.set(place, await folder.addCrash(place));
      const { runs, inputs, blocks, constructors } = result;
      const describe = (isUnfinished: boolean) => result.places.filter((place) => place.isUnfinished === isUnfinished).map((place) => {
        const { stopped, where, inputs, notes } = place;
        const file = paths.get(place)?.path ?? null;
        return new Item({ where, stopped, inputs, file, note: notes }, `${where ? `${where}: ` : ""}${stopped} (${inputs} ${inputs === 1 ? "input" : "inputs"})${file ? `, ${file}` : ""}${notes.map((note) => `. ${note}`).join("")}`);
      });
      const [places, unfinished] = [describe(false), describe(true)];
      const first = paths.values().next().value;
      return {
        length: 0,
        report: () => ({
          places: places.length > 0 ? places : null,
          unfinished,
          blocks: blocks.map((one) => new Item({ ...one }, `${one.file}: ${one.ran} of ${one.all}, in the functions that it got to`)),
          runs,
          inputs: new Item({ count: inputs, folder: folder.inputs }, `${inputs} that run new code, in ${folder.inputs}. The next fuzz here starts from them`),
          again: first ? againText(name!, texts, given, options, first) : null,
          constructors,
          note: noteOf(places.length, unfinished.length, result.notSeen, start.program.missing),
        }),
      };
    },
  },
};

function noteOf(places: number, unfinished: number, notSeen: number, missing: readonly string[]): string {
  const stops = unfinished > 0 ? ". What is unfinished hides the code after it. --returns gives a result to a function or a system call that is not here, such as --returns getppid=5, and --file gives it a file that it opens" : "";
  const libraries = unfinished > 0 && missing.length > 0 ? `. ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not here: give the folder with --libraries` : "";
  return `${places > 0 ? "one bug can have many places" : "nothing found. That does not say that there is no bug: look at how many blocks ran"}${notSeen > 0 ? `. There are ${notSeen} more, with fewer inputs` : ""}${stops}${libraries}`;
}

/** The command that runs one of the inputs alone. */
function againText(name: string, texts: readonly string[], given: readonly FuzzArgument[], { path, chosenLibraries, settings, results, input, files }: RunOptions, file: { path: string; size: number }): string {
  const words = texts.map((text, i) => {
    const argument = given[i]!;
    return argument.kind === "size" ? String(file.size) : argument.kind === "input" ? `${argument.isText ? "textfile" : "file"}:${file.path}` : text;
  });
  const options = [...chosenLibraries.flatMap((place) => ["--libraries", place]), ...settings.flatMap((text) => ["--set", text]), ...results.flatMap((text) => ["--returns", text]), ...(input === null ? [] : ["--stdin", input]), ...files.flatMap((text) => ["--file", text.replace(INPUT_FILE, (_, name) => `${name}=${file.path}`)])];
  return ["gander", "emulate", path, name, ...options, ...(words.some((word) => word.startsWith("-")) ? ["--"] : []), ...words].map(shellWord).join(" ");
}
