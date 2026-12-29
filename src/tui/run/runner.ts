import type { Location, Module, Resume, RunView, ShareQuestion } from "../../engine/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Project } from "../model/project.ts";
import type { Workspace } from "../model/workspace.ts";
import type { Asked } from "../view/TextInput.tsx";
import { Breakpoints } from "./breakpoints.ts";
import { MemoryPane } from "./memoryPane.ts";
import { Stopping } from "./stopping.ts";
import { VariablesPane } from "./variablesPane.ts";

type Question = Asked & ({ kind: "arguments"; file: Workspace; start: Address } | { kind: "result" } | { kind: "debug" });

/** The function that runs in the emulator, or the process of the program, as the screen shows it. */
export class Runner {
  question: Question | null = null;
  /** null: nothing runs. */
  view: RunView | null = null;
  /** How many descriptions of the code came. The engines of the libraries know by it that the memory can be another one. */
  stops = 0;
  readonly breakpoints = new Breakpoints();
  readonly memory: MemoryPane;
  readonly variables: VariablesPane;
  /** The code runs, and `view` is what it was before. */
  isRunning = false;
  /** What the program waits for before it starts. */
  preparing: string | null = null;
  /** What the user gave to each function, for the next time. */
  private readonly given = new Map<string, string>();
  private readonly stopping = new Stopping();
  /** How the user got to the program the last time. */
  private server = "qemu";
  /** The call in the centre. */
  call = 0;
  /** The file whose engine runs the code. */
  file: Workspace | null = null;

  constructor(private readonly project: Project) {
    this.memory = new MemoryPane(project);
    this.variables = new VariablesPane(project);
  }

  /** Something runs, is paused or starts. */
  isActiveIn(file: Workspace): boolean {
    return this.file === file && (this.isRunning || this.view !== null);
  }

  /** The code of a file runs, and its memory can be read now. */
  isStoppedIn(file: Workspace): boolean {
    return this.file === file && this.view !== null && !this.isRunning;
  }

  /** A process is stopped, and can have a file as a library. */
  isStoppedNear(file: Workspace): boolean {
    return this.file !== file && this.view !== null && !this.view.ended && !this.isRunning;
  }

  /** Asks the engine that runs the code for what the engine of a library needs. */
  async askFor(library: Workspace, id: number, question: ShareQuestion): Promise<void> {
    await library.engine.shared(id, (await this.file?.engine.share(question)) ?? null);
  }

  /** The next instruction is there. */
  isAt(path: string, address: Address): boolean {
    const at = this.view?.at;
    return at?.address === address && at.path === path;
  }

  /** Asks for the arguments of the function in the centre, and gets it ready to run. */
  askArguments(): void {
    const file = this.project.active;
    const { current, listing } = file;
    if (current?.kind !== "code" || !listing.page || this.isRunning) return;
    const { signature, name } = listing.page;
    this.ask({ kind: "arguments", file, start: current.function, title: `Emulate ${signature ?? name}`, text: this.given.get(`${file.path} ${current.function}`) ?? "", problem: null });
  }

  /** Asks how to get to the gdbserver of the program. */
  askServer(): void {
    if (!this.isRunning) this.askServerAgain(null);
  }

  /** `how`: `host:port`, or a command that talks with gdbserver. */
  async debug(how: string): Promise<void> {
    this.server = how.trim();
    this.isRunning = true;
    const { project } = this;
    const file = await this.take(project.openProgram());
    this.preparing = "The program starts";
    project.changed();
    if (file.file.kind !== "open") await file.analyzed; // it was closed to have more memory
    const view = await file.engine.debug(this.server, this.breakpoints.all, project.libraries.places);
    this.isRunning = false;
    this.preparing = null;
    if (this.file !== file) return project.changed(); // the user ended it before it started
    if ("problem" in view) this.askServerAgain(view.problem);
    else this.show(view);
  }

  /** Opens a core dump of the program, which is like a process that cannot run again. */
  async openCore(path: string): Promise<{ problem: string } | null> {
    const { project } = this;
    this.isRunning = true;
    const file = await this.take(project.openProgram());
    await file.analyzed; // before that, the functions of its calls can be missing
    const view = await file.engine.openCore(path, project.libraries.places);
    this.isRunning = false;
    if ("problem" in view) {
      this.file = null;
      return view;
    }
    this.show(view);
    return null;
  }

  /** Puts a breakpoint at the selected instruction, or takes it away. */
  async toggleBreakpoint(): Promise<void> {
    const { here, listing, path, editor } = this.project.active;
    if (here?.kind !== "code" || listing.selected?.kind !== "instruction") return editor.say("Only an instruction can have a breakpoint");
    if (this.isRunning) return editor.say("Stop the program first, with d");
    const at = { path, address: here.at };
    const isOn = this.breakpoints.toggle(at);
    this.project.changed();
    const isKnown = (await this.file?.engine.setBreakpoint(at, isOn)) ?? true;
    if (!isKnown && isOn) editor.say("The breakpoint waits until the program has this file");
  }

  async answer(text: string): Promise<void> {
    const question = this.question!;
    if (question.kind === "debug") {
      this.question = null;
      return this.debug(text);
    }
    if (question.kind === "result") return this.go({ kind: "giveResult", text }, question);
    this.given.set(`${question.file.path} ${question.start}`, text);
    this.isRunning = true;
    const { engine } = await this.take(question.file);
    await this.wait(engine.emulate(question.start, text, this.breakpoints.all), { ...question, text });
  }

  /** Runs one instruction or more. At an import that gander does not know, only the user can say how to go on. */
  async resume(how: Resume): Promise<void> {
    if (!this.view || this.isRunning) return;
    const { waitsFor, ended } = this.view;
    if (how.kind !== "stepBack" && ended) return;
    if (how.kind !== "stepBack" && waitsFor !== null) return this.ask({ kind: "result", title: `What ${waitsFor} gives back`, text: "0", problem: null });
    await this.go(how, null);
  }

  /** Runs until the selected instruction. */
  async runToRow(): Promise<void> {
    const { here, path } = this.project.active;
    if (here?.kind === "code") await this.resume({ kind: "runTo", at: { path, address: here.at } });
  }

  /** Stops the code while it runs, or ends it when it does not. */
  stop(): void {
    if (this.isRunning && !this.stopping.isStuck) {
      this.stopping.wait(() => this.project.active.editor.say("The program does not stop. d again ends it"));
      return void this.file?.engine.interrupt();
    }
    if (this.isRunning) return void this.end();
    if (!this.view) return;
    void this.end();
  }

  /** Ends the code also while it runs or starts. */
  async end(): Promise<void> {
    const { file } = this;
    this.view = null;
    this.file = null;
    this.memory.close();
    void this.variables.refresh();
    this.project.refreshValues(); // from the memory to the file
    this.project.changed();
    await file?.engine.stopRun();
  }

  /** Shows the calls and the registers of another thread, which the next steps run. */
  async openThread(id: string): Promise<void> {
    if (this.view && !this.isRunning) await this.wait(this.file!.engine.selectThread(id), null);
  }

  /** Goes to the code of a call. Without the file of a library, asks where it is. */
  openCall(index: number): void {
    this.call = index;
    void this.variables.refresh();
    this.followCode(this.view!.calls[index]!, () => this.openCall(index));
  }

  /** Goes to the function that called with 1, or to the one that it called with -1. It leaves out those whose files gander does not have. */
  moveCall(delta: 1 | -1): void {
    const { calls } = this.view!;
    let next = this.call + delta;
    while (calls[next]?.at === null) next += delta;
    if (calls[next]) this.openCall(next);
  }

  /** Goes to code. Without its file, gets the file first and then does `again`. */
  followCode({ at, module }: { at: Location | null; module: Module | null }, again: () => void): void {
    if (at) return this.project.openLocation(at);
    if (module) void this.project.libraries.followModule(this.file!, module, () => void this.look().then((isDone) => isDone && again()));
  }

  /** Gets the files of libraries from the computer of the process, and gives those that came. */
  async getLibraries(names: readonly string[]): Promise<string[]> {
    const { file, project: { active: { editor } } } = this;
    if (!file || this.view?.kind !== "process" || this.isRunning) return [];
    editor.say(`Getting ${names.join(" and ")} from the computer of the process`);
    this.project.changed();
    const paths = await Promise.all(names.map((name) => file.engine.getLibrary(name)));
    editor.clearMessage();
    return paths.filter((path) => path !== null);
  }

  /** The calls after one of a library need the file of the library. */
  private async look(): Promise<boolean> {
    const { project, file } = this;
    if (!file || this.isRunning) return false;
    return this.update(file, await file.engine.look(project.libraries.places));
  }

  /** After a change in a file. A core dump never stops again, so its names would stay old. */
  async refresh(file: Workspace): Promise<void> {
    const active = this.view?.kind === "core" ? this.view.threads.find(({ isActive }) => isActive) : undefined;
    if (active && this.file === file) this.update(file, await file.engine.selectThread(active.id));
  }

  /** Shows a new description of the same stop. false: there is none. */
  private update(file: Workspace, view: RunView | { problem: string } | null): boolean {
    if (this.file !== file || !view || "problem" in view) return false;
    this.view = view;
    this.stops++;
    this.memory.refresh();
    void this.variables.refresh();
    this.project.refreshValues();
    this.project.changed();
    return true;
  }

  /** Makes a file the one that runs code, and ends what another one runs. */
  private async take(file: Workspace): Promise<Workspace> {
    await this.end();
    this.file = file;
    return file;
  }

  closeQuestion(): void {
    this.question = null;
    this.project.changed();
  }

  private askServerAgain(problem: string | null): void {
    this.ask({ kind: "debug", title: "Debug with qemu, host:port, or a command such as ssh box gdbserver - ./a.out", text: this.server, problem });
  }

  private ask(question: Question): void {
    this.question = question;
    this.project.changed();
  }

  private go(how: Resume, question: Question | null): Promise<void> {
    return this.wait(this.file!.engine.resume(how), question);
  }

  /** Shows where the function stopped, or asks again when the answer cannot be used. */
  private async wait(answer: Promise<RunView | { problem: string } | null>, question: Question | null): Promise<void> {
    this.isRunning = true;
    this.question = null;
    this.project.changed();
    const view = await answer;
    this.stopping.end();
    this.isRunning = false;
    if (view === null) {
      const isProcess = this.view?.kind === "process";
      this.view = null;
      this.project.refreshValues();
      return this.project.active.editor.say(isProcess ? "The connection with the debugger ended" : "The emulator ended because of a bug in it");
    }
    if (!("problem" in view)) return this.show(view);
    if (question) this.ask({ ...question, ...view });
    else this.project.active.editor.say(view.problem);
  }

  private show(view: RunView): void {
    this.view = view;
    this.stops++;
    // A crash is often in libc, and the user wants the code that they are reading.
    this.call = view.kind === "core" ? Math.max(0, view.calls.findIndex(({ at }) => at?.path === this.file!.path)) : 0;
    const at = view.calls[this.call]?.at ?? view.at;
    if (at) this.project.showRunning(at);
    if (view.ended) this.memory.close();
    else this.memory.refresh();
    void this.variables.refresh();
    this.project.refreshValues();
    this.project.changed();
  }
}
