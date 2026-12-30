import { type Connected, numberOf, type Output, type ProcessRegions, type QemuProgram, type Region, type RegisterValues, type Stop, Target, type Thread } from "../../debugger/index.ts";
import { type Decoder, openDecoder } from "../../decoder/index.ts";
import { type Address, address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";
import { registerValue } from "../run/liveValues.ts";
import { returnOfCallAt } from "./callAt.ts";
import { ProcessModules } from "./modules.ts";
import { isNormalSignal, isOfProgram, NORMAL_SIGNALS, TRAP } from "./signals.ts";
import { Interruption } from "./interruption.ts";
import { closeTarget, lastOutput } from "./closeTarget.ts";
import type { LoadedProgram } from "./loadedProgram.ts";
import { startTarget } from "./startTarget.ts";
import { WantedStops } from "./wantedStops.ts";
import { Watches, type Write } from "./watches.ts";
import { whenEnded } from "./whenEnded.ts";

/** A process of the open file. All its addresses are those that the process sees. */
export class Process {
  /** Where the user wants to stop. */
  readonly breakpoints = new Set<Address>();
  private regionList: ProcessRegions | null = null;
  /** The end of `runTo`. */
  private temporary: Address | null = null;
  /** The thread that the user looks at and steps. null: the one that stopped. */
  private selected: string | null = null;
  /** The signals that stopped threads, which get them when they go on. */
  private readonly signals = new Map<string, number>();
  /** Where threads stopped. A breakpoint there does not stop them again when the process goes on. */
  private readonly places = new Map<string | null, Address>();
  /** Where the threads were that another one interrupted in the middle of a step. They stop once more, there or after the instruction. */
  private readonly unfinished = new Map<string | null, Address>();
  /** The numbers of the system calls where the user wants to stop. */
  private systemCalls: readonly number[] = [];
  readonly wanted: WantedStops;
  readonly watches: Watches;
  /** `finishWrite` got to a stop that `run` did not give yet. */
  private isEarly = false;
  /** Those of the active thread, because each question can take long. null: nobody asked for them. */
  private known: Promise<RegisterValues> | null = null;
  /** They are the same until the process runs. null: nobody asked for them. */
  private threadList: Promise<readonly Thread[]> | null = null;

  private constructor(
    readonly target: Target, public modules: ProcessModules, readonly decoder: Decoder, private readonly connected: Connected,
    /** The process ran before gander, so gander must not end it. */
    readonly wasRunning: boolean, public stop: Stop, readonly interruption = new Interruption(target, connected),
  ) {
    this.wanted = new WantedStops(target);
    this.watches = new Watches(target);
  }

  /** `path`: the one of the open file. `server`: `host:port`, a command that talks with gdbserver, or what QEMU has to run. `say`: gets what takes long. A program that starts now runs until its first instruction. */
  static async start(open: OpenImage, path: string, server: string | QemuProgram, say: (text: string) => void): Promise<Process | { problem: string }> {
    const started = await startTarget(open, path, server, say);
    if ("problem" in started) return started;
    const { target, connected, wasRunning, program } = started;
    const process = new Process(target, new ProcessModules(target, [program.module]), await openDecoder(), connected, wasRunning, target.start);
    await process.stopped(target.start);
    // Before its first instruction, the loader puts the libraries in memory. A static program is there already.
    if (!wasRunning && (await process.place()).pc !== program.ready) await process.runTo(program.ready);
    if (process.ended) {
      await process.close();
      return { problem: `the program ended before its first instruction${connected.output.text === "" ? "" : `: ${connected.output.text.trim()}`}` };
    }
    if (typeof server === "string") connected.output.startAgain(); // gdbserver wrote it, and not the program
    return process;
  }

  /** After `exec`: forgets all about the old program, and runs until the first instruction of the new one. */
  async enter({ module, ready }: LoadedProgram): Promise<void> {
    const { reason } = this.stop;
    for (const old of [this.breakpoints, this.signals, this.places, this.unfinished, this.watches]) old.clear();
    this.regionList = null;
    this.modules = new ProcessModules(this.target, [module]);
    if ((await this.place()).pc !== ready) await this.runTo(ready);
    await this.stopAtCalls(this.systemCalls);
    if (this.stop.reason.kind === "breakpoint") this.isBecause(reason);
  }

  /** Gives each process that the program makes with `fork`, as soon as it is there. It waits until it is told to go on, with the breakpoints of this one at that moment, because this one can start another program at once. null: it ended before. */
  onFork(listener: (made: Promise<Process | null>) => void): void {
    this.connected.onFork = (connected) => listener(this.fork(connected, this.modules.list, [...this.breakpoints], this.watches.wanted).catch(whenEnded(null)));
  }

  private async fork(connected: Connected, modules: ProcessModules["list"], breakpoints: readonly Address[], watches: Watches["wanted"]): Promise<Process> {
    const target = await Target.connect(connected.channel);
    await target.ignoreSignals(NORMAL_SIGNALS);
    const made = new Process(target, new ProcessModules(target, modules), this.decoder, connected, false, target.start);
    made.wanted.condition = this.wanted.condition;
    await made.stopped(target.start);
    for (const at of breakpoints) await made.setBreakpoint(at, true);
    await made.watches.take(watches);
    await made.stopAtCalls(this.systemCalls);
    return made;
  }

  /** The last thing that the process wrote. */
  get output(): Output {
    return this.connected.output;
  }

  get ended(): boolean {
    return this.stop.reason.kind === "exited" || this.stop.reason.kind === "killed";
  }

  async setBreakpoint(at: Address, isOn: boolean): Promise<void> {
    this.breakpoints[isOn ? "add" : "delete"](at);
    await this.target.setBreakpoint(at, isOn);
  }

  /** false: the target cannot. */
  async stopAtCalls(calls: readonly number[]): Promise<boolean> {
    this.systemCalls = calls;
    return calls.length === 0 || this.target.stopAtCalls(calls);
  }

  /** Runs until something stops the process that the user wants to know about. */
  async run(): Promise<void> {
    if (this.isEarly && !(this.isEarly = false) && await this.isWanted()) return;
    while (!(await this.goOn()) || !(await this.isWanted()));
  }

  private async isWanted(): Promise<boolean> {
    return this.temporary !== null && this.stop.reason.kind === "breakpoint" ? true : this.wanted.has(this.stop.reason, () => this.registers());
  }

  /** Runs the instruction that stopped the process because it writes to memory of `watches`, and says what it did. null: it stopped for another reason. */
  async finishWrite(): Promise<Write | null> {
    const [{ thread }, { pc }] = [this.stop, await this.place()];
    if (this.watches.isPending(thread)) {
      await this.leaveBreakpoint(thread, pc);
      this.isEarly = this.stop.reason.kind !== "step";
      if (this.isEarly && !this.ended && (await this.place()).pc === pc) return null; // something stopped it before the write
    }
    return this.ended ? null : this.watches.finished();
  }

  /** false: nothing happened that the user wants to know, and it has to go on again. */
  private async goOn(): Promise<boolean> {
    for (const [thread, pc] of [...this.places]) if (this.stopsAt(pc) || this.watches.isPending(thread)) {
      await this.leaveBreakpoint(thread, pc);
      if (this.stop.reason.kind !== "step") return true;
      if (this.stop.thread !== thread) return this.explain();
    }
    if (this.interruption.isAsked) return this.isBecause({ kind: "interrupted" });
    const signals = new Map(this.signals);
    this.signals.clear();
    this.places.clear();
    await this.wanted.giveCondition(this.temporary !== null);
    await this.stopped(await this.target.run(signals));
    // A breakpoint there did not stop it yet.
    const { reason } = this.stop;
    if (isNormalSignal(reason) || reason.kind === "entersSystem" || reason.kind === "leavesSystem") this.places.delete(this.stop.thread);
    return reason.kind !== "step" || this.explain();
  }

  /** Runs the instruction of a breakpoint. A signal that comes first, such as the one of a timer, waits until after it. If not, its function would return to the breakpoint, which would stop again. */
  private async leaveBreakpoint(thread: string | null, pc: Address): Promise<void> {
    let waiting: number | null = null;
    for (;;) {
      await this.stepInstruction(thread, pc);
      const { reason } = this.stop;
      if (thread === null || this.stop.thread !== thread || this.interruption.isAsked) break;
      if (reason.kind !== "signal" || !isNormalSignal(reason) || (waiting ?? reason.signal) !== reason.signal) break;
      waiting = reason.signal;
      this.signals.delete(thread);
    }
    if (waiting !== null && !this.ended && !this.signals.has(thread!)) this.signals.set(thread!, waiting);
  }

  /** Finds why the process stopped, when the target did not say it. false: it is about an old step. */
  private async explain(): Promise<boolean> {
    const { thread } = this.stop;
    const { pc } = await this.place();
    const before = this.unfinished.get(thread);
    this.unfinished.delete(thread);
    if (before === pc) return false; // it did not run its instruction, and the user knows this stop already
    if (this.stopsAt(pc)) return this.isBecause({ kind: "breakpoint" });
    const isOwnTrap = this.interruption.takeTrap();
    if (this.interruption.isAsked) return this.isBecause({ kind: "interrupted" });
    if (before !== undefined || isOwnTrap) return false; // something else stopped the process before `interrupt` did
    // The program has its own `int3`, or another one sent the signal. gdb keeps it, but then the program does not do what it does alone.
    if (thread !== null && isOfProgram(await this.target.about("siginfo"))) this.signals.set(thread, TRAP);
    return this.isBecause({ kind: "signal", signal: TRAP });
  }

  private isBecause(reason: Stop["reason"]): true {
    this.stop = { ...this.stop, reason };
    return true;
  }

  /** Runs one instruction of the active thread, also when it leaves its file. */
  async step(): Promise<void> {
    await this.stepInstruction(this.thread, (await this.place()).pc);
  }

  /** Runs until the function of the active thread returns to `caller`. */
  async stepOut(caller: Address): Promise<void> {
    await this.runTo(caller, (await this.place()).stack + 1n); // the same function can also return there from a call inside this one
  }

  /** Makes another thread the active one, until the process runs. false: it is gone. */
  async select(thread: string): Promise<boolean> {
    if (!(await this.target.select(thread))) return false;
    this.selected = thread === this.stop.thread ? null : thread;
    this.known = null;
    return true;
  }

  /** The active thread. null: the target does not say which one stopped. */
  get thread(): string | null {
    return this.selected ?? this.stop.thread;
  }

  /** Where the active thread is, when nobody has to ask for it. */
  get knownPlace(): Stop["place"] {
    return this.selected === null ? this.stop.place : null;
  }

  /** Runs one instruction, and all that it calls. */
  async stepOver(): Promise<void> {
    const { pc, stack } = await this.place();
    const end = await returnOfCallAt(this.target, this.decoder, pc);
    await (end === null ? this.step() : this.runTo(end, stack));
  }

  /** Runs until an address. `stack`: a call to the same function from inside has a lower one, and does not count. */
  async runTo(to: Address, stack: bigint | null = null): Promise<void> {
    const { thread } = this;
    this.temporary = to;
    this.sendBreakpoint(to, true);
    for (;;) {
      await this.run();
      if (this.stop.reason.kind !== "breakpoint" || stack === null) break;
      const place = await this.place();
      if (place.pc !== to || (this.stop.thread === thread && place.stack >= stack)) break;
    }
    this.temporary = null;
    if (!this.ended && !this.breakpoints.has(to)) this.sendBreakpoint(to, false);
  }

  /** Ends a process that gander started, and leaves any other one as it was. */
  close(): Promise<void> {
    return closeTarget(this.target, this.connected, this.ended ? "ended" : this.wasRunning ? [...this.breakpoints] : "ours");
  }

  /** The memory that the process has now. Empty: the target does not say it. */
  async regions(): Promise<readonly Region[]> {
    this.regionList ??= this.target.regionsOf(numberOf(this.stop.thread ?? "0")); // any thread of the process has the same memory
    return (await this.regionList.read()) ?? [];
  }

  /** All the threads. It also looks for new libraries. */
  threads(): Promise<readonly Thread[]> {
    return (this.threadList ??= Promise.all([this.target.threads(), this.modules.refresh()]).then(([threads]) => threads));
  }

  registers(): Promise<RegisterValues> {
    return (this.known ??= this.target.registers());
  }

  /** Most targets do not run the instruction of a breakpoint, so the breakpoint has to go away for a moment. */
  private async stepInstruction(thread: string | null, pc: Address): Promise<void> {
    const isStop = this.stopsAt(pc) && !this.target.stepsBreakpoints;
    if (isStop) this.sendBreakpoint(pc, false);
    const signal = this.signals.get(thread ?? "") ?? null;
    this.signals.delete(thread ?? "");
    this.places.delete(thread);
    await this.wanted.giveCondition(this.temporary !== null);
    await this.stopped(await this.target.step(thread, signal));
    if (this.stop.thread === thread) this.unfinished.delete(thread);
    else this.unfinished.set(thread, pc);
    if (isStop && !this.ended) this.sendBreakpoint(pc, true);
  }

  private async stopped(stop: Stop): Promise<void> {
    this.stop = stop = this.interruption.explain(stop);
    this.wanted.stopped(stop);
    this.selected = this.known = this.threadList = null;
    if (this.ended) return lastOutput(this.connected);
    this.places.set(stop.thread, (await this.place()).pc);
    await this.watches.stopped(stop);
    if (stop.reason.kind === "signal" && stop.thread !== null) this.signals.set(stop.thread, stop.reason.signal);
  }

  /** Does not wait for the answer, which could take long. The target does things in order, and the next question says when it is gone. */
  private sendBreakpoint(at: Address, isOn: boolean): void {
    this.target.setBreakpoint(at, isOn).catch(() => {});
  }

  private stopsAt(at: Address): boolean {
    return this.breakpoints.has(at) || this.temporary === at;
  }

  private async place(): Promise<{ pc: Address; stack: Address }> {
    if (this.knownPlace) return this.knownPlace;
    const registers = await this.registers();
    return { pc: address(registerValue(registers, "rip")), stack: address(registerValue(registers, "rsp")) };
  }
}
