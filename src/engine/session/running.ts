import { join } from "node:path";
import type { Address } from "../../shared/index.ts";
import { CoreSession } from "../crash/core/coreSession.ts";
import type { FindFile } from "../crash/core/moduleFiles.ts";
import { isCoreDump } from "../crash/readStacks.ts";
import { DebugSession } from "../debugging/debugSession.ts";
import { LibraryStore } from "../debugging/libraryStore.ts";
import { readServer } from "../debugging/qemuServer.ts";
import { placeAt, StopPoints } from "../debugging/stopPoints.ts";
import { EmulationSession } from "../emulation/emulationSession.ts";
import type { OpenImage } from "../openImage.ts";
import type { Location } from "../project/linkScope.ts";
import type { CallQuestion, VariableRow } from "../run/callVariables.ts";
import type { MemoryView } from "../run/liveMemory.ts";
import { LibraryRun } from "../run/libraryRun.ts";
import type { ShareQuestion } from "../run/shareRun.ts";
import type { FoundInRun, Resume, Run, RunView } from "../run/run.ts";
import type { Links } from "./links.ts";
import type { ValuePage } from "./rows.ts";
import type { ValueQuestion } from "./valuePage.ts";

/** Answers what the screen asks about code of an open image that runs, or that stopped forever in a core dump. */
export class Running {
  /** It waits for what starts. */
  private run: Promise<Run | null> = Promise.resolve(null);
  /** The file as a library of a process that another engine has. */
  private library: LibraryRun;
  /** The questions of `library` that wait. */
  private readonly asked = new Map<number, (answer: never) => void>();
  private lastAsked = 0;

  /** `path`: the one of the file. `cache`: the folder for what gander can get again. `say`: gets what takes long before a program starts. */
  constructor(private opened: OpenImage, private readonly path: string, private readonly links: Links, private readonly cache: string, private readonly askRun: (id: number, question: ShareQuestion) => void, private readonly say: (text: string) => void) {
    this.library = this.openLibrary();
  }

  /** Uses another analysis of the same file for what starts from now on. What runs keeps its own. */
  use(opened: OpenImage): void {
    this.opened = opened;
    this.library = this.openLibrary();
  }

  private openLibrary(): LibraryRun {
    const ask = (question: ShareQuestion) => new Promise<never>((resolve) => {
      this.asked.set(++this.lastAsked, resolve);
      this.askRun(this.lastAsked, question);
    });
    return new LibraryRun(this.opened, this.path, {
      stop: (...given) => ask({ about: "stop", ask: given }), regions: (...given) => ask({ about: "regions", ask: given }), bytes: (...given) => ask({ about: "bytes", ask: given }), texts: (...given) => ask({ about: "texts", ask: given }),
    });
  }

  /** Gets a function ready to run in the emulator. */
  emulate(start: Address, text: string, breakpoints: readonly Location[]): Promise<RunView | { problem: string }> {
    return this.start(() => EmulationSession.start(this.opened, this.path, start, text, breakpoints));
  }

  /** Starts the program, or takes control of a process of it. `how`: `qemu` with the arguments of the program, `host:port`, or a command that talks with gdbserver. `places`: where its libraries can be. */
  debug(how: string, breakpoints: readonly Location[], places: readonly string[]): Promise<RunView | { problem: string }> {
    return this.start(async () => DebugSession.start(this.opened, this.path, await readServer(how, this.opened.image, this.path, places), new StopPoints(breakpoints.map((at) => placeAt(at))), this.fileFinder(places), new LibraryStore(join(this.cache, "libraries")), this.say));
  }

  /** Opens a core dump of the program. `places`: where its libraries can be. */
  openCore(path: string, places: readonly string[]): Promise<RunView | { problem: string }> {
    return this.start(() => CoreSession.start(this.opened, this.path, path, this.fileFinder(places)));
  }

  isCoreDump(path: string): Promise<boolean> {
    return isCoreDump(path);
  }

  async resume(how: Resume): Promise<RunView | { problem: string } | null> {
    return (await this.run)!.resume(how);
  }

  /** Describes what runs again, after the user said where more libraries are. */
  async look(places: readonly string[]): Promise<RunView | null> {
    return (await this.run)?.look(this.fileFinder(places)) ?? null;
  }

  /** Gets the file of a library from the computer of the process that runs. null: it cannot. */
  async getLibrary(name: string): Promise<string | null> {
    return (await this.run)?.getLibrary(name) ?? null;
  }

  /** Finds an address of what runs: the one of a place of a file, or of text such as "rsp+0x20". */
  async findInRun(what: Location | string): Promise<FoundInRun> {
    return (await this.run)?.find(what) ?? { problem: "Nothing runs" };
  }

  /** The memory of what runs. null: it is not there. */
  async memory(inside: Address, around: Address, margin: number, width: number): Promise<MemoryView | null> {
    return (await this.run)?.memory(inside, around, margin, width) ?? null;
  }

  /** The value that a variable of the file has now. null: nothing runs, or its memory does not have the file. */
  async runValue(question: ValueQuestion): Promise<ValuePage | null> {
    return (await this.run)?.value(question) ?? null;
  }

  /** The arguments and the local variables of a call. null: there is no debug information about its function. */
  async variables(question: CallQuestion): Promise<VariableRow[] | null> {
    return (await this.run)?.variables(question) ?? null;
  }

  /** Like `runValue`, for a file that is a library of what another engine runs. `stop`: a number that is new each time that it stops. */
  libraryValue(stop: number, question: ValueQuestion): Promise<ValuePage | null> {
    return this.library.value(stop, question);
  }

  /** Like `variables`, for a call in a library. */
  libraryVariables(stop: number, question: CallQuestion): Promise<VariableRow[] | null> {
    return this.library.variables(stop, question);
  }

  /** Answers the engine of a library. null: nothing runs, or it has no libraries. */
  async share({ about, ask }: ShareQuestion): Promise<unknown> {
    const shared = (await this.run)?.shared as Record<string, (...ask: unknown[]) => unknown> | null | undefined;
    return (shared && (await shared[about]!(...ask))) ?? null;
  }

  /** The answer to a question of this engine. */
  async shared(id: number, answer: unknown): Promise<void> {
    this.asked.get(id)!(answer as never);
    this.asked.delete(id);
  }

  async selectThread(id: string): Promise<RunView | { problem: string } | null> {
    return (await this.run)!.selectThread(id);
  }

  /** Stops the code that runs. The answer to `resume` says where. */
  async interrupt(): Promise<void> {
    (await this.run)?.interrupt();
  }

  /** false: what runs does not have the file yet. */
  async setBreakpoint(at: Location, isOn: boolean): Promise<boolean> {
    return (await this.run)?.setBreakpoint(at, isOn) ?? true;
  }

  async stopRun(): Promise<void> {
    await (await this.run)?.stop();
    this.run = Promise.resolve(null);
  }

  private fileFinder(places: readonly string[]): FindFile {
    return async (module) => {
      const scope = await this.links.scope(this.path, places);
      const link = "problem" in scope ? null : await scope.findModule(module);
      return link?.kind === "found" ? link.path : null;
    };
  }

  private async start(start: () => Promise<{ run: Run; view: RunView } | { problem: string }>): Promise<RunView | { problem: string }> {
    await this.stopRun();
    const starting = start();
    this.run = starting.then((started) => ("problem" in started ? null : started.run));
    const started = await starting;
    return "problem" in started ? started : started.view;
  }
}
