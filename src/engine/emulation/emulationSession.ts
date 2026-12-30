import { basename } from "node:path";
import { ConnectionEnded } from "../../debugger/index.ts";
import { type Address, address, hex } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";
import type { Location } from "../project/linkScope.ts";
import { type CallQuestion, CallVariables, type VariableRow } from "../run/callVariables.ts";
import { LiveValues, registerValue, STACK_SIZE } from "../run/liveValues.ts";
import { findAddress } from "../run/findAddress.ts";
import { LiveMemory, type MemoryView } from "../run/liveMemory.ts";
import { Turns } from "../run/turns.ts";
import { PageMemory } from "../run/pageMemory.ts";
import { type FileInRun, runValuePage } from "../run/runValues.ts";
import type { FoundInRun, Resume, Run, RunView } from "../run/run.ts";
import { ModuleFiles } from "../crash/core/moduleFiles.ts";
import type { ValuePage } from "../session/rows.ts";
import type { ValueQuestion } from "../session/valuePage.ts";
import { codePlaceText } from "../uses/describeUse.ts";
import { type EmulatedCall, readEmulatedCalls } from "./calls.ts";
import { type Argument, parseArgument, splitArguments } from "./argument.ts";
import { addressText, findPlace, meaningOf, stopText } from "./describe.ts";
import { Emulation } from "./emulation.ts";
import { systemCallOf } from "./systemCall.ts";
import { outputText, resultText } from "./report.ts";

/** A function that the screen emulates. */
export class EmulationSession implements Run {
  readonly shared = null;
  private readonly values: LiveValues;
  private readonly files: ModuleFiles;
  private calls: readonly EmulatedCall[] = [];
  private readonly live: LiveMemory;
  private readonly variablesOfCalls: CallVariables;
  private readonly inRun: FileInRun;
  private readonly turns = new Turns();

  private constructor(private readonly open: OpenImage, private readonly path: string, private readonly emulation: Emulation, private readonly start: Address) {
    this.files = new ModuleFiles(async () => path);
    this.live = new LiveMemory(emulation.target, () => emulation.target.emulator.regions(), {
      startingAt: (at) => {
        const inFile = emulation.toImage(at);
        return inFile && open.names.at(inFile);
      },
      meaningOf: (value) => meaningOf(open, emulation, value),
      regionName: ({ start, end }) => {
        // A region has whole pages, so its first address can be before what the file has.
        const isFile = open.image.mappings.some(({ address: first, size }) => emulation.toProgram(first) < end && emulation.toProgram(address(first + size)) > start);
        return isFile ? basename(path) : meaningOf(open, emulation, start)?.replace(/[+-]0x.*/, "") ?? "the thread";
      },
    });
    this.inRun = { toRun: (at) => emulation.toProgram(at), toFile: (at) => emulation.toImage(at), textOf: (at) => addressText(open, emulation, at) };
    this.variablesOfCalls = new CallVariables(open, this.live, this.inRun);
    this.values = new LiveValues(emulation.target, (value) => {
      const name = meaningOf(open, emulation, value);
      // A name says more than the text of a string in the file, which it already is.
      return { name, text: name !== null && emulation.toImage(value) === null };
    });
  }

  /** Gets a function ready to run. `path`: the one of the file. `text`: the arguments as the user types them. */
  static async start(open: OpenImage, path: string, start: Address, text: string, breakpoints: readonly Location[]): Promise<{ run: Run; view: RunView } | { problem: string }> {
    const given: Argument[] = [];
    for (const part of splitArguments(text)) {
      const argument = parseArgument(part, open.names);
      if ("problem" in argument) return argument;
      given.push(argument);
    }
    const emulation = await Emulation.start(open, start, given, { files: [{ open, name: basename(path) }] });
    if ("problem" in emulation) return emulation;
    const run = new EmulationSession(open, path, emulation, start);
    for (const at of breakpoints) await run.setBreakpoint(at, true);
    return { run, view: await run.describe() };
  }

  async resume(how: Resume): Promise<RunView | { problem: string } | null> {
    this.emulation.isInterrupted = false; // now, because the user can ask to stop while this waits for its turn
    try {
      return await this.turns.add(() => this.goOn(how));
    } catch (error) {
      if (!(error instanceof ConnectionEnded)) throw error;
      await this.stop();
      return null;
    }
  }

  private async goOn(how: Resume): Promise<RunView | { problem: string }> {
    const { emulation } = this;
    switch (how.kind) {
      case "step": await emulation.step(); break;
      case "stepOver": await emulation.stepOver(); break;
      case "stepOut": {
        const caller = this.calls[1]?.returnsTo;
        await (caller ? emulation.stepOut(caller) : emulation.run(Infinity)); // the first function returns to nobody
        break;
      }
      case "stepBack": await emulation.stepBack(); break;
      case "run": await emulation.run(Infinity); break;
      case "runTo": {
        if (how.at.path !== this.path) return { problem: "The emulator only has the file of the function" };
        await emulation.runTo(how.at.address);
        break;
      }
      case "giveResult": {
        const argument = parseArgument(how.text, this.open.names);
        if (!("kind" in argument) || argument.kind !== "integer") return { problem: `${how.text} is not a whole number` };
        await emulation.giveResult(argument.value);
      }
    }
    return this.describe();
  }

  async selectThread(): Promise<{ problem: string }> {
    return { problem: "The emulator has only one thread" };
  }

  find(what: Location | string): Promise<FoundInRun> {
    return this.turns.add(() => this.findNow(what));
  }

  private async findNow(what: Location | string): Promise<FoundInRun> {
    const { emulation, path } = this;
    const at = typeof what === "string" ? findAddress(what, await emulation.target.registers()) : what.path === path ? emulation.toProgram(what.address) : null;
    const region = at === null ? null : await this.live.regionOf(at);
    if (at === null || !region) return { problem: `The function has no memory at ${typeof what === "string" ? what : hex(what.address)}` };
    if (region.isCode && typeof what === "string") return { kind: "code", at: { path, address: emulation.toImage(at)! }, module: null };
    return { kind: "memory", at: address(at) };
  }

  memory(inside: Address, around: Address, margin: number, width: number): Promise<MemoryView | null> {
    return this.turns.add(() => this.live.view(inside, around, margin, width));
  }

  value(question: ValueQuestion): Promise<ValuePage | null> {
    return this.turns.add(() => runValuePage(this.open, this.live, this.inRun, question));
  }

  variables(question: CallQuestion): Promise<VariableRow[] | null> {
    return this.turns.add(() => this.variablesOfCalls.read(question));
  }

  async getLibrary(): Promise<null> {
    return null;
  }

  interrupt(): void {
    this.emulation.interrupt();
  }

  look(): Promise<RunView> {
    return this.describe();
  }

  /** The emulator never has another file, so the breakpoints of the others wait for a process. */
  async setBreakpoint({ path, address: at }: Location, isOn: boolean): Promise<boolean> {
    if (path === this.path) await this.emulation.setBreakpoint(at, isOn);
    return true;
  }

  async stop(): Promise<void> {
    this.emulation.target.close();
  }

  private async describe(): Promise<RunView> {
    const { open, emulation, start } = this;
    const { target, stop, steps } = emulation;
    const registers = await emulation.registers();
    this.live.stopped(new PageMemory(target));
    const at = await findPlace(emulation, registerValue(registers, "rip"), registerValue(registers, "rsp"));
    const inFile = at && emulation.toImage(at);
    this.calls = stop.kind === "returned" ? [] : await readEmulatedCalls(open, emulation, registers, this.files);
    this.variablesOfCalls.stopped(this.calls.map(({ state }) => state));
    const isPaused = stop.kind === "step" || stop.kind === "breakpoint";
    return {
      kind: "emulator",
      at: inFile && { path: this.path, address: inFile },
      stopped: await stopText(open, emulation, at),
      isBad: !isPaused && stop.kind !== "returned",
      waitsFor: stop.kind === "import" && stop.how === "call" ? stop.import.sourceName : stop.kind === "systemCall" ? systemCallOf(open, await target.registers()).name : null,
      ended: stop.kind === "returned",
      result: stop.kind === "returned" ? await resultText(open, start, emulation, registers) : null,
      steps, output: (await outputText(emulation)) ?? "", threads: [],
      calls: this.calls.map(({ at }) => ({ at: { path: this.path, address: at }, module: null, where: codePlaceText(open, at) })),
      ...(await this.values.describe(registers, (top) => target.read(top, STACK_SIZE))),
    };
  }
}
