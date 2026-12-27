import { basename } from "node:path";
import { realPath, type StackView, type UsesSearch } from "../../engine/index.ts";
import { hex } from "../../shared/index.ts";
import { NO_PROJECT, type Project } from "../model/project.ts";
import type { Workspace } from "../model/workspace.ts";
import type { Asked } from "../view/TextInput.tsx";

interface Contents { title: string; stacks: readonly StackView[] }

interface Shown extends Contents {
  /** The file that has the calls, or the thing whose uses these are. */
  file: Workspace;
  /** Gives them again after a change in a file, because a function can have another name. null: they stay as they are. */
  load: (changed: Workspace) => Promise<Contents | null>;
}

/** The places that the user follows next to the code: the calls of a crash log, those that bring data to a function, or the uses of something in the files of the project. */
export class Stacks {
  /** For the path of a crash log. */
  question: Asked | null = null;
  /** null: there are none. */
  shown: Shown | null = null;
  /** The frame in the centre, counting those of all the stacks. */
  selected = 0;
  /** The search for the uses that are shown, while it goes on. */
  private search: UsesSearch | null = null;
  private logPath = "";
  /** The program of the log. */
  private program: string;

  /** A log to open when the analysis of its file ends, because before that the functions of its calls can be missing. */
  private waits: { log: string; file: string } | null;

  constructor(private readonly project: Project, log: string | null) {
    this.program = project.program;
    this.waits = log === null ? null : { log, file: project.program };
  }

  /** Asks which log to open, or closes what is there. */
  toggleCrash(): void {
    const { runner } = this.project;
    if (runner.view?.kind === "core") return void runner.end();
    if (this.shown) this.close();
    else this.ask(this.logPath, null);
    this.project.changed();
  }

  /** Takes away what is shown. */
  close(): void {
    this.search?.stop();
    this.search = null;
    this.shown = null;
  }

  async openLog(path: string, workspace = this.project.active): Promise<void> {
    const { file, editor } = workspace;
    this.question = null;
    this.logPath = path.trim();
    if (file.kind !== "open" || !file.progress.done) {
      this.waits = { log: this.logPath, file: workspace.path };
      return editor.say("The log opens when the analysis ends");
    }
    if (await workspace.engine.isCoreDump(this.logPath)) {
      const problem = await this.project.runner.openCore(this.logPath);
      if (problem) this.ask(this.logPath, problem.problem);
      return;
    }
    this.program = this.project.program;
    const stacks = await this.readCrash(workspace);
    if ("problem" in stacks) this.ask(this.logPath, stacks.problem);
    else {
      const load = async (changed: Workspace) => {
        if (changed !== workspace) return null;
        const stacks = await this.readCrash(workspace);
        return "problem" in stacks ? null : { title: "Crash", stacks };
      };
      this.show({ file: workspace, title: "Crash", stacks, load });
    }
    this.project.changed();
  }

  /** Shows how data from outside can get to the function in the centre. */
  async showRoutes(): Promise<void> {
    const workspace = this.project.active;
    const { current, engine, editor } = workspace;
    if (current?.kind !== "code") return editor.say("Only a function has calls that lead to it");
    const read = async () => ({ title: `From outside to ${await engine.nameOf(current)}`, stacks: await engine.routes(current.function) });
    const contents = await read();
    if (contents.stacks.length === 0) return editor.say(`No calls lead to ${await engine.nameOf(current)} from outside`);
    // The first frame is far away, and the user is in the function that they want to read.
    this.close();
    this.shown = { file: workspace, ...contents, load: async (changed) => (changed === workspace ? read() : null) };
    this.selected = -1;
    this.project.changed();
  }

  /** Shows what uses the thing in the centre, in all the files of the project. They come one file after another. */
  async showProjectUses(): Promise<void> {
    const { active: file, own, runner } = this.project;
    const { current, editor, engine, path } = file;
    if (!own) return editor.say(NO_PROJECT);
    if (!own.has(path)) return editor.say("This file is not in the project. a adds it");
    if (runner.view) return editor.say("End the code that runs first, with d");
    if (!current) return;
    const at = current.kind === "code" ? current.function : current.kind === "value" ? current.variable : current.at;
    const readName = async () => (await engine.nameOf(current)) ?? hex(at);
    let name = await readName();
    this.close();
    const stacks: StackView[] = [];
    let ended = false;
    const contents = (): Contents => {
      const count = stacks.reduce((sum, { frames }) => sum + frames.length, 0);
      // The name goes last, because it can be too long for the panel.
      return { stacks: [...stacks], title: `${ended ? "" : "So far, "}${count.toLocaleString("en-US")} ${count === 1 ? "use" : "uses"} in the project of ${name}` };
    };
    const load = async (changed: Workspace) => {
      if (changed === file) name = await readName();
      // Before the analysis ends, some of the uses are missing.
      if (changed.file.kind !== "open" || !changed.file.progress.done) return contents();
      for (const [i, stack] of stacks.entries()) {
        if (stack.used?.path === realPath(changed.path)) stacks[i] = { ...stack, frames: await changed.engine.useFrames(stack.used.address) };
      }
      return contents();
    };
    const show = () => {
      this.shown = { file, ...contents(), load };
      this.project.changed();
    };
    const search = own.findUses(path, at, (view) => {
      stacks.push(view);
      show();
      const opened = this.project.openedFile(view.used!.path);
      if (opened) void this.refresh(opened); // the search can have read it before an edit
    });
    this.search = search;
    this.selected = -1;
    show();
    const diagnostics = await search.end;
    this.search = null;
    ended = true;
    if (stacks.length > 0) show();
    else this.close();
    const problems = diagnostics.map(({ part, problem }) => `${basename(part)}: ${problem}`);
    const message = [...(stacks.length > 0 ? [] : [`No file of the project uses ${name}`]), ...problems].join(". ");
    if (message !== "") this.project.active.editor.say(message);
    this.project.changed();
  }

  closeQuestion(): void {
    this.question = null;
    this.project.changed();
  }

  /** Goes to the code of a frame. */
  select(index: number): void {
    this.selected = index;
    const { at, module } = this.frames[index]!;
    const { file, stacks } = this.shown!;
    if (at !== null) this.project.openLocation({ path: stacks[this.placeOf(index)[0]]!.used?.path ?? file.path, address: at });
    else if (module) void this.project.libraries.followModule(file, module, (path) => void this.openIn(path, ...this.placeOf(index)));
    else this.project.changed();
  }

  /** Goes to the next frame with 1, or to the one before with -1. It leaves out those of other files. */
  move(delta: 1 | -1): void {
    const { runner } = this.project;
    if (runner.view) return runner.moveCall(delta);
    const { frames } = this;
    let next = this.selected + delta;
    while (frames[next]?.at === null) next += delta;
    if (frames[next]) this.select(next);
  }

  analysisEnded(file: Workspace): void {
    void this.refresh(file); // more calls can lead to the function now
    if (this.waits?.file !== file.path) return;
    void this.openLog(this.waits.log, file);
    this.waits = null;
  }

  /** After a change in a file. */
  async refresh(file: Workspace): Promise<void> {
    const { shown } = this;
    const contents = await shown?.load(file);
    if (!contents || this.shown?.load !== shown!.load) return; // the user asked for something else meanwhile
    this.shown = { ...this.shown, ...contents };
    this.project.changed();
  }

  private get frames() {
    return this.shown?.stacks.flatMap(({ frames }) => frames) ?? [];
  }

  private show(shown: Shown): void {
    this.close();
    this.shown = shown;
    this.select(this.frames.findIndex(({ at }) => at !== null));
  }

  private ask(text: string, problem: string | null): void {
    this.question = { title: "Crash log or core dump to open", text, problem };
  }

  private readCrash({ engine }: Workspace): Promise<readonly StackView[] | { problem: string }> {
    return engine.crash(this.logPath, this.program, this.project.libraries.places);
  }

  /** The stack of a frame, and its place in the stack. */
  private placeOf(index: number): [number, number] {
    let left = index;
    const stack = this.shown!.stacks.findIndex(({ frames }) => (left -= frames.length) < 0);
    return [stack, left + this.shown!.stacks[stack]!.frames.length];
  }

  /** Goes to a frame of the crash log in the file of a library. */
  private async openIn(path: string, stack: number, frame: number): Promise<void> {
    const file = this.project.openFile(path);
    void this.refresh(this.shown!.file); // a core dump can have more calls with the file of the library
    await file.analyzed; // the names in the log are not enough to find a function that has none
    const stacks = await this.readCrash(file);
    const at = "problem" in stacks ? null : stacks[stack]?.frames[frame]?.at;
    if (at) file.goTo(at);
    else file.editor.say("gander cannot find the code of this call");
  }
}
