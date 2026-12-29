import { basename } from "node:path";
import { ConnectionEnded, numberOf, type Output, type QemuProgram, type StopReason } from "../../debugger/index.ts";
import { type Address, address, endsSoon } from "../../shared/index.ts";
import type { FindFile, ModuleFiles } from "../crash/core/moduleFiles.ts";
import type { OpenImage } from "../openImage.ts";
import { keyOf, type Location } from "../project/linkScope.ts";
import { Turns } from "../run/turns.ts";
import { type CallQuestion, CallVariables, type VariableRow } from "../run/callVariables.ts";
import { LiveValues, STACK_SIZE } from "../run/liveValues.ts";
import { LiveMemory, type MemoryView } from "../run/liveMemory.ts";
import { ProcessPlaces, stoppedText } from "../run/processPlaces.ts";
import type { FoundInRun, Resume, Run, RunView } from "../run/run.ts";
import { runValuePage } from "../run/runValues.ts";
import { SharedRun, type ShareQuestions } from "../run/shareRun.ts";
import type { ValuePage } from "../session/rows.ts";
import type { ValueQuestion } from "../session/valuePage.ts";
import type { Condition } from "./condition.ts";
import { filesOf, findLibraryFunction, keepLibrary } from "./libraries.ts";
import type { LibraryStore } from "./libraryStore.ts";
import { anyProgramIn, openFileIn } from "./loadedProgram.ts";
import { MemoryStops } from "./memoryStops.ts";
import { Process } from "./process.ts";
import { type MemoryAnswer, type MemoryQuestion, readMemory } from "./readMemory.ts";
import { takeSnapshot } from "./snapshot.ts";
import { stopText } from "./stopText.ts";
import { type InSystem, inSystem } from "./waits.ts";
import type { WantedStops } from "./wantedStops.ts";
import type { Write } from "./watches.ts";
import { whenEnded } from "./whenEnded.ts";

/** How long a process can take to stop, in milliseconds. */
const MAX_WAIT = 2000;

/** A process that the user debugs. */
export class DebugSession implements Run {
  private readonly values: LiveValues;
  /** Ends when the process stops. null: it does not run. */
  private running: Promise<unknown> | null = null;
  /** Where the function of the active thread returns. null: nothing says it. */
  private caller: Address | null = null;
  /** The breakpoints of libraries that are not in memory yet. */
  private readonly waiting = new Map<string, Location>();
  readonly memoryStops: MemoryStops;
  private readonly live: LiveMemory;
  private readonly variablesOfCalls: CallVariables;
  private readonly sharedRun: SharedRun;
  readonly shared: ShareQuestions = {
    stop: (path) => this.whenStopped(() => this.sharedRun.stop(path), null),
    regions: () => this.whenStopped(() => this.sharedRun.regions(), []),
    bytes: (at, size) => this.whenStopped(() => this.sharedRun.bytes(at, size), null),
    texts: (at) => this.sharedRun.texts(at),
  };
  private readonly turns = new Turns();

  private readonly places: ProcessPlaces;
  /** The programs that it started with `exec`. */
  readonly started: string[] = [];
  /** Its number in the system. */
  readonly number: number;

  private constructor(private readonly open: OpenImage, readonly path: string, private readonly process: Process, private readonly store: LibraryStore, files: ModuleFiles) {
    this.number = numberOf(process.stop.thread ?? "0");
    this.places = new ProcessPlaces(open, path, files, () => process.modules.list);
    this.memoryStops = new MemoryStops(open, path, process, this.places, (name) => this.getLibrary(name));
    this.values = new LiveValues(process.target, (value) => this.places.meaningOf(value));
    this.live = new LiveMemory(process.target, () => process.regions(), {
      startingAt: (at) => this.places.startingAt(at),
      meaningOf: (value) => this.places.nameOf(value),
      regionName: ({ name }) => basename(name),
    });
    this.variablesOfCalls = new CallVariables(open, this.live, this.places);
    process.wanted.toProcess = (at) => this.places.toRun(at);
    this.sharedRun = new SharedRun(this.places, process.target, () => process.regions());
  }

  /** `path`: the one of the open file. `server`: `host:port`, a command that talks with gdbserver, or what QEMU has to run. `breakpoints`: those that the user already put. */
  static async start(open: OpenImage, path: string, server: string | QemuProgram, breakpoints: readonly Location[], findFile: FindFile, store: LibraryStore, say: (text: string) => void = () => {}): Promise<{ run: DebugSession; view: RunView } | { problem: string }> {
    try {
      const process = await Process.start(open, path, server, say);
      if ("problem" in process) return process;
      const run = new DebugSession(open, path, process, store, filesOf(path, findFile, store));
      for (const at of breakpoints) run.waiting.set(keyOf(at), at);
      return { run, view: await run.describe() };
    } catch (error) {
      if (!(error instanceof ConnectionEnded)) throw error;
      return { problem: "the connection ended before the program started" };
    }
  }

  /** As `Process.onFork`. */
  onFork(listener: (made: Promise<DebugSession | null>) => void): void {
    this.process.onFork((process) => listener(process.then((process) => {
      if (process === null) return null;
      const made = new DebugSession(this.open, this.path, process, this.store, this.places.files);
      for (const [key, at] of this.waiting) made.waiting.set(key, at);
      made.memoryStops.take(this.memoryStops);
      return made;
    })));
  }

  async resume(how: Resume): Promise<RunView | { problem: string } | null> {
    const { process } = this;
    switch (how.kind) {
      case "step": return this.goOn(() => process.step());
      case "stepOver": return this.goOn(() => process.stepOver());
      case "stepOut": {
        const { caller } = this;
        return caller === null ? { problem: "gander does not know where this function returns" } : this.goOn(() => process.stepOut(caller));
      }
      case "run": return this.goOn(() => process.run(), true);
      case "runTo": {
        const to = this.places.toProcess(how.at);
        return to === null ? { problem: `The process does not have ${basename(how.at.path)}` } : this.goOn(() => process.runTo(to));
      }
      case "stepBack": case "giveResult": return { problem: "Only the emulator can go back" };
    }
  }

  async look(findFile: FindFile): Promise<RunView | null> {
    this.places.files = filesOf(this.path, findFile, this.store);
    return this.goOn(async () => {});
  }

  async selectThread(id: string): Promise<RunView | { problem: string } | null> {
    let isThere = true;
    const view = await this.goOn(async () => { isThere = await this.process.select(id); });
    return isThere ? view : { problem: `The thread ${id} ended` };
  }

  find(what: Location | string): Promise<FoundInRun> {
    return this.turns.add(async () => this.places.find(what, await this.process.registers(), this.live)).catch(whenEnded({ problem: "The connection with gdbserver ended" }));
  }

  read(question: MemoryQuestion): Promise<MemoryAnswer> {
    return readMemory(question, this.process, this.live, this.places, this.process.decoder);
  }

  inSystem(calls: RunView["calls"]): Promise<InSystem> {
    return this.whenStopped(() => inSystem(this.process, this.places, calls), null);
  }

  memory(inside: Address, around: Address, margin: number, width: number): Promise<MemoryView | null> {
    return this.turns.add(() => this.live.view(inside, around, margin, width)).catch(whenEnded(null));
  }

  value(question: ValueQuestion): Promise<ValuePage | null> {
    return this.whenStopped(() => runValuePage(this.open, this.live, this.places, question), null);
  }

  variables(question: CallQuestion): Promise<VariableRow[] | null> {
    return this.whenStopped(() => this.variablesOfCalls.read(question), null);
  }

  async getLibrary(name: string): Promise<string | null> {
    const module = this.process.modules.list.slice(1).find(({ path }) => basename(path) === name);
    if (!module || this.running) return null; // gdbserver does not answer while the process runs
    return keepLibrary(module, this.places.files, this.store, (path) => this.turns.add(() => this.process.target.readFile(path)));
  }

  /** The function of a library that the process has now. `library`: such as `libc` or `libc.so.6`. null: the first one that has the name. */
  findFunction(name: string, library: string | null): Promise<Location | { problem: string }> {
    return findLibraryFunction(name, library, this.process.modules.list.slice(1), this.places.files, (name) => this.getLibrary(name), this.open.names);
  }

  /** Also stops before these system calls. Those and the breakpoints only stop it when `condition` is true. false: the server cannot. */
  async stopAt(systemCalls: readonly number[], condition: Condition | null): Promise<boolean> {
    this.process.wanted.condition = condition;
    return this.process.stopAtCalls(systemCalls);
  }

  get reason(): StopReason {
    return this.process.stop.reason;
  }

  /** If the user wants the stop of a breakpoint where the process is now. The process goes on from it, so that does not stop it. */
  isWantedHere = (): Promise<boolean> => this.process.wanted.has({ kind: "breakpoint" }, () => this.process.registers());
  get wanted(): Pick<WantedStops, "skipped" | "unread" | "isUnknown"> {
    return this.process.wanted;
  }

  async setBreakpoint(at: Location, isOn: boolean): Promise<boolean> {
    const found = this.places.toProcess(at);
    if (found !== null) {
      await this.process.setBreakpoint(found, isOn);
    } else if (isOn) {
      this.waiting.set(keyOf(at), at);
    } else {
      this.waiting.delete(keyOf(at));
    }
    return found !== null;
  }

  /** What an address of the process is, such as `parse+0x12`. */
  textOf(at: Address): string {
    return this.places.textOf(at);
  }

  /** As `Process.finishWrite`. */
  finishWrite(): Promise<Write | null> {
    return this.whenStopped(() => this.process.finishWrite(), null);
  }

  interrupt(): void {
    this.process.interruption.ask();
  }

  /** The last thing that the process wrote. After `stop` it is complete. */
  get output(): Output {
    return this.process.output;
  }

  async stop(): Promise<void> {
    if (this.running) {
      this.interrupt();
      if (!(await endsSoon(this.running, MAX_WAIT))) return this.process.target.close(); // a server can look at the connection only when the process stops
    }
    try {
      await this.process.close();
    } catch (error) {
      if (!(error instanceof ConnectionEnded)) throw error; // it is gone, which is what we want
    }
  }

  /** Waits until the process stops. `ended`: the answer when there is no process. */
  private async whenStopped<T>(answer: () => Promise<T>, ended: T): Promise<T> {
    return this.process.ended ? ended : this.turns.add(answer).catch(whenEnded(ended));
  }

  /** `isRun`: it goes on when the process starts another program. */
  private async goOn(go: () => Promise<void>, isRun = false): Promise<RunView | null> {
    this.process.interruption.isAsked = false; // it is for one `resume` of the user
    const going = this.turns.add(() => this.runAndDescribe(go, isRun));
    this.running = going;
    const view = await going;
    this.running = null;
    return view;
  }

  private async runAndDescribe(go: () => Promise<void>, isRun: boolean): Promise<RunView | null> {
    try {
      await go();
      while (await this.enterProgram() && isRun) await this.process.run();
      return await this.describe();
    } catch (error) {
      if (!(error instanceof ConnectionEnded)) throw error;
      return null;
    }
  }

  /** After `exec`, the breakpoints wait until the process has their files again. false: it still has the same program. */
  private async enterProgram(): Promise<boolean> {
    const { process } = this;
    const { reason } = process.stop;
    if (reason.kind !== "exec") return false;
    this.started.push(reason.path);
    for (const at of process.breakpoints) {
      const module = this.places.moduleAt(at);
      const place = module && this.places.files.locate(module, at);
      if (place) this.waiting.set(keyOf(place), place);
    }
    await process.enter((await openFileIn(process.target, this.open, this.path)) ?? (await anyProgramIn(process.target, reason.path)));
    if (process.ended) return false;
    await process.modules.refresh();
    await this.places.files.load(process.modules.list);
    await this.putWaiting();
    await this.memoryStops.putAgain();
    return process.stop.reason.kind === "exec"; // a signal can stop it before
  }

  /** Puts the breakpoints whose files are in memory now. */
  private async putWaiting(): Promise<void> {
    for (const [key, at] of this.waiting) if (this.places.toProcess(at) !== null) {
      this.waiting.delete(key);
      await this.setBreakpoint(at, true);
    }
  }

  private async describe(): Promise<RunView> {
    const { process } = this;
    const { reason } = process.stop;
    const common = { kind: "process", waitsFor: null, result: null, steps: null } as const;
    if (process.ended) return { ...common, at: null, stopped: await stopText(process), isBad: reason.kind === "killed", ended: true, registers: [], stack: [], threads: [], calls: [], output: process.output.text };
    const [{ registers, memory, threads, frames, states }, stopped] = await Promise.all([takeSnapshot(process, this.places.files), stopText(process)]);
    this.live.stopped(memory);
    this.variablesOfCalls.stopped(states);
    this.sharedRun.calls = states;
    await this.putWaiting();
    const [, second] = frames;
    this.caller = second ? address(second.pc!) : null;
    const calls = frames.map((frame) => this.places.callOf(frame));
    const first = calls[0]!;
    return {
      ...common, ended: false, at: first.at, isBad: reason.kind === "signal", output: process.output.text, ...(await this.values.describe(registers, (at) => memory.read(at, STACK_SIZE))),
      threads: threads.map(({ id, name }) => ({ id, name: `${name} ${numberOf(id)}`.trim(), isActive: id === process.thread })),
      stopped: stoppedText(stopped, first), calls,
    };
  }
}
