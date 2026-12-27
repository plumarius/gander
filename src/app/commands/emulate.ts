import { basename } from "node:path";
import { describeEmulation, Emulation, parseArgument } from "../../engine/index.ts";
import { Item } from "../output.ts";
import { type RunCommand, USUAL_SECONDS } from "./command.ts";
import { type EmulationStart, readAll, readStart } from "./emulationStart.ts";

export const emulateCommands: Record<string, RunCommand> = {
  emulate: {
    needs: "emulator",
    summary: "Run one function in an emulator, away from the system: its result and what it changed",
    args: "<function> [argument ...]",
    options: ["set", "returns", "stdin", "seconds", "libraries"],
    run: async (file, [name, ...texts], options) => {
      const start = await readStart(file, name!, options);
      if ("problem" in start) return start;
      const { opened, entry, path, setup } = start;
      const given = readAll(texts, (text) => parseArgument(text, opened.names));
      if ("problem" in given) return given;
      const emulation = await Emulation.start(opened, entry.address, given, setup);
      if ("problem" in emulation) return { problem: `${name}: ${emulation.problem}` };
      try {
        await emulation.run(options.seconds ?? USUAL_SECONDS);
        const { changes, ...report } = await describeEmulation(opened, entry.address, emulation);
        return {
          length: 0,
          report: () => ({
            file: opened === file ? null : basename(path), ...report, changes: changes.map(({ what, value }) => new Item({ what, value }, `${what} = ${value}`)),
            note: noteOf(start, emulation, name!),
          }),
        };
      } finally {
        emulation.target.close();
      }
    },
  },
};

/** Where the user can find what the function needs. */
function noteOf({ opened: { image }, program }: EmulationStart, { stop }: Emulation, name: string): string | null {
  if (stop.kind !== "import") return null;
  const { sourceName, from } = stop.import;
  const libraries = program.notFound(stop.import);
  // A library can use what only its program has, and then nothing says the name of the library that has it.
  const isOfProgram = from.kind === "any" && program.files[0]!.open.image === image && image.details.elf.type === "shared" && image.details.elf.interpreter === null;
  if (libraries.length === 0 && !isOfProgram) return null;
  const places = [...(isOfProgram ? [`the program that uses this library, and then run the function from there: gander emulate <program> ${name}`] : []), ...(libraries.length > 0 ? [`${libraries.join(", ")}, and then give the folder with --libraries`] : [])];
  return `${sourceName} can be in ${places.join(". Or in ")}`;
}
