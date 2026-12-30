import type { FuzzPlace, InputPlace } from "../../debugger/index.ts";
import { type Address, address } from "../../shared/index.ts";
import type { FuzzArgument } from "../emulation/argument.ts";
import type { EmulatedFile } from "../emulation/emulatedFile.ts";
import { Emulation, type EmulationOptions } from "../emulation/emulation.ts";
import { placeOf } from "../emulation/givenMemory.ts";
import { RETURN } from "../emulation/layout.ts";
import { failedText } from "../emulation/report.ts";
import type { OpenImage } from "../openImage.ts";
import { registerValue } from "../run/liveValues.ts";

const WORD = 8n;

/** What is the same for each input. `inputFile`: the path of the file that gets the input. Without it, an argument does. */
export interface FuzzSetting extends EmulationOptions { inputFile?: string }

/** One emulator that fuzzes, with its own random numbers. */
export class FuzzJob {
  runs = 0;
  /** They wait until the emulator ends what it does, so nobody else has to wait for it. */
  private seeds: Uint8Array[] = [];
  private inputs = 0;
  private places = 0;

  private constructor(private readonly emulation: Emulation) {}

  /** `given`: one of them is the input, when no file is. */
  static async start(open: OpenImage, start: Address, given: readonly FuzzArgument[], { inputFile, ...options }: FuzzSetting, longest: number, random: number): Promise<FuzzJob | { problem: string }> {
    const emulation = await Emulation.start(open, start, given, options);
    if ("problem" in emulation) return emulation;
    const input: InputPlace = inputFile === undefined ? inputArgument(given) : { kind: "file", path: inputFile };
    const { target } = emulation;
    const top = registerValue(await target.registers(), "rsp");
    const isStarted = await target.emulator.startFuzzer({
      input, longest, end: RETURN, random,
      sizes: emulation.sizes.map((place) => ("register" in place ? place.register : address(top + WORD + BigInt(place.entry) * WORD))),
      files: [...emulation.files].sort((a, b) => Number(b.open === open) - Number(a.open === open)).map(rangeOf),
    });
    if (!isStarted) {
      target.close();
      return { problem: "the input does not fit in the memory of the emulator" };
    }
    return new FuzzJob(emulation);
  }

  failedConstructors(open: OpenImage): string[] {
    return failedText(open, this.emulation);
  }

  /** Gives it inputs to start from, or that another one found. */
  addSeeds(seeds: readonly Uint8Array[]): void {
    this.seeds.push(...seeds);
  }

  /** Goes on for some time. `found`: inputs that run other code than the ones before. `stops`: the first input for each new place. */
  async run(milliseconds: number): Promise<{ found: Uint8Array[]; stops: Uint8Array[] }> {
    const { emulator } = this.emulation.target;
    await Promise.all(this.seeds.splice(0).map((seed) => emulator.addSeed(seed)));
    const { runs, inputs, places } = await emulator.fuzz(milliseconds);
    const found = await Promise.all(Array.from({ length: inputs - this.inputs }, (_, i) => emulator.fuzzInput(this.inputs + i)));
    const stops = await Promise.all(Array.from({ length: places - this.places }, (_, i) => emulator.fuzzPlace(this.places + i)));
    [this.runs, this.inputs, this.places] = [runs, inputs, places];
    return { found, stops: stops.map(({ shortest }) => shortest) };
  }

  /** Where inputs stopped the program. */
  found(): Promise<FuzzPlace[]> {
    return Promise.all(Array.from({ length: this.places }, (_, i) => this.emulation.target.emulator.fuzzPlace(i)));
  }

  /** The code of the file that ran. */
  async reached(): Promise<{ start: Address; end: Address }[]> {
    const ranges = await this.emulation.target.emulator.reached();
    return ranges.map(({ start, end }) => ({ start: this.emulation.toImage(start)!, end: address(this.emulation.toImage(start)! + end - start) }));
  }

  close(): void {
    this.emulation.target.close();
  }
}

function inputArgument(given: readonly FuzzArgument[]): InputPlace {
  const index = given.findIndex(({ kind }) => kind === "input");
  const { isText } = given[index] as Extract<FuzzArgument, { kind: "input" }>;
  return { kind: isText ? "text" : "bytes", at: placeOf(index) };
}

function rangeOf(file: EmulatedFile): { start: Address; size: bigint } {
  const { mappings } = file.open.image;
  const [first, last] = [mappings[0]!, mappings.at(-1)!];
  return { start: file.toProgram(first.address), size: last.address + last.size - first.address };
}
