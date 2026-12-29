import type { Diagnostic } from "../../shared/index.ts";
import type { Folders } from "../storage/folders.ts";
import type { Project } from "../project/project.ts";
import type { ShareQuestion } from "../run/shareRun.ts";
import type { Place } from "./place.ts";
import type { Running } from "./running.ts";
import type { Session } from "./session.ts";

/** What the screen can ask about the file. The names and the arguments are those of `Session`. */
type FileTopic = "functions" | "listing" | "frame" | "data" | "value" | "uses" | "useFrames" | "nameOf" | "locate" | "findPlace" | "search" | "searchComments" | "rename" | "comment" | "mark" | "toggleReturns" | "toggleStart" | "targets" | "declare" | "include" | "field" | "link" | "findModule" | "crash" | "routes" | "undo" | "redo";
/** What it can ask about code that runs. The names and the arguments are those of `Running`. */
type RunTopic = "emulate" | "debug" | "isCoreDump" | "openCore" | "look" | "selectThread" | "getLibrary" | "findInRun" | "memory" | "runValue" | "variables" | "libraryValue" | "libraryVariables" | "share" | "shared" | "resume" | "interrupt" | "setBreakpoint" | "stopRun";
export type Topic = FileTopic | RunTopic;
type Answers = Pick<Session, FileTopic> & Pick<Running, RunTopic>;

/** The engine, seen from the thread of the screen. */
export type Engine = { [T in Topic]: (...ask: Parameters<Answers[T]>) => Promise<Awaited<ReturnType<Answers[T]>>> } & { stop(): void };

/** The first message to the engine. */
export interface Start { path: string; folders: Folders; project: Project | null }

export interface Question { id: number; topic: Topic; ask: unknown[] }

/** How far the discovery of functions is. */
export interface Progress { functions: number; done: boolean }

export type EngineEvent =
  /** `start` is null when the file has nothing in memory. `refusal`: why its edits cannot change, when it is not in the project. */
  | { kind: "opened"; hash: string; refusal: string | null; start: Place | null; diagnostics: readonly Diagnostic[] }
  | { kind: "progress"; progress: Progress }
  /** It needs something from the engine that has the process. The answer goes to `shared`. */
  | { kind: "asksRun"; id: number; question: ShareQuestion }
  /** `text`: what takes long before the program can start, such as a download. */
  | { kind: "preparesRun"; text: string }
  /** Another gander, or a command, wrote something, or the types that somebody declared got to other functions. */
  | { kind: "edited" }
  /** A correction changed, and the answers are of the old analysis until `corrected`. */
  | { kind: "analyzesAgain" }
  /** `text`: what the new analysis changed. */
  | { kind: "corrected"; functions: number; text: string }
  /** What the user and agents declared does not compile together, for example after an undo. */
  | { kind: "declarationsFailed"; problem: string }
  /** The file cannot be used. */
  | { kind: "failed"; problem: string };

export type WorkerMessage = EngineEvent | { kind: "answer"; id: number; answer: unknown };
