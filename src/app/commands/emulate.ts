import { basename } from "node:path";
import { describeEmulation, Emulation, findUnknownFile, type OpenImage, parseArgument } from "../../engine/index.ts";
import { elfOf } from "../../loaders/index.ts";
import { Item } from "../output.ts";
import { type RunCommand, USUAL_SECONDS } from "./command.ts";
import { type EmulationStart, readAll, readStart } from "./emulationStart.ts";
import { parseWanted, saveFiles } from "./savedFiles.ts";
import { shellWord } from "./shellWord.ts";

export const emulateCommands: Record<string, RunCommand> = {
  emulate: {
    needs: "emulator",
    summary: "Run one function in an emulator, away from the system: its result and what it changed",
    args: "<function> [argument ...]",
    options: ["set", "returns", "stdin", "file", "get", "seconds", "libraries"],
    run: async (file, [name, ...texts], options) => {
      const start = await readStart(file, name!, options);
      if ("problem" in start) return start;
      const { opened, entry, path, setup } = start;
      const given = readAll(texts, (text) => parseArgument(text, opened.names));
      if ("problem" in given) return given;
      const wanted = parseWanted(options.gets);
      if ("problem" in wanted) return wanted;
      const emulation = await Emulation.start(opened, entry.address, given, setup);
      if ("problem" in emulation) return { problem: `${name}: ${emulation.problem}` };
      try {
        await emulation.run(options.seconds ?? USUAL_SECONDS);
        const { changes, notes, ...report } = await describeEmulation(opened, entry.address, emulation);
        const { emulator } = emulation.target;
        const written = (await emulator.writtenFiles()).map((file) => new Item({ ...file }, `${file.path} (${file.size} ${file.size === 1 ? "byte" : "bytes"})`));
        const saved = await saveFiles(wanted, (path) => emulator.readFile(path));
        const note = [noteOf(start, emulation, name!), await noteOfFile(opened, emulation), ...notes, ...saved].filter((note) => note !== null);
        return {
          length: 0,
          report: () => ({
            file: opened === file ? null : basename(path), ...report, changes: changes.map(({ what, value }) => new Item({ what, value }, `${what} = ${value}`)), files: written, note,
          }),
        };
      } finally {
        emulation.target.close();
      }
    },
  },
};

/** How to give a file that nobody spoke about. */
async function noteOfFile(opened: OpenImage, emulation: Emulation): Promise<string | null> {
  const file = await findUnknownFile(opened, emulation);
  return file && `only you know if there is a file ${file.path}. Give it with --file ${shellWord(file.path)}=<path>, or say that it is not there with --returns ${file.call}=-2`;
}

/** Where the user can find what the function needs. */
function noteOf({ opened: { image }, program }: EmulationStart, { stop }: Emulation, name: string): string | null {
  if (stop.kind !== "import") return null;
  const { sourceName, from } = stop.import;
  const inLibrary = program.whereIs(stop.import);
  // A library can use what only its program has, and then nothing says the name of the library that has it.
  const isOfProgram = from.kind === "any" && program.files[0]!.open.image === image && image.type === "shared" && elfOf(image)?.interpreter === null;
  if (inLibrary === null && !isOfProgram) return null;
  const places = [...(isOfProgram ? [`the program that uses this library, and then run the function from there: gander emulate <program> ${name}`] : []), ...(inLibrary === null ? [] : [inLibrary])];
  return `${sourceName} can be in ${places.join(". Or in ")}`;
}
