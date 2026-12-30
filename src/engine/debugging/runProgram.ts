import { basename } from "node:path";
import type { Heard, HeapUse, KnownBlock, Output, QemuProgram } from "../../debugger/index.ts";
import { type Address, hex } from "../../shared/index.ts";
import type { FindFile } from "../crash/core/moduleFiles.ts";
import type { OpenImage } from "../openImage.ts";
import { keyOf, type Location } from "../project/linkScope.ts";
import type { LiveValue, RunView } from "../run/run.ts";
import type { Condition } from "./condition.ts";
import { DebugSession } from "./debugSession.ts";
import type { LibraryStore } from "./libraryStore.ts";
import { Processes } from "./processes.ts";
import type { MemoryAnswer, MemoryQuestion } from "./readMemory.ts";
import { canaryNote, globalNote } from "./overflowNotes.ts";
import { badReturnNote, crashNote, peerNote, startedNotes } from "./runNotes.ts";
import { MEMORY_SIGNALS } from "./signals.ts";
import type { InSystem } from "./waits.ts";
import { systemCallName } from "./systemCalls.ts";
import type { WatchQuestion, Write } from "./watches.ts";
import { cutNotes, linesOf } from "./written.ts";

/** `address` null: gander does not have its file. */
export interface StopCall { where: string; address: Address | null }

/** `givenTo` and `freedBy`: the code that called `malloc` and `free`, such as `parse+0x12`. */
export interface StopBlock { at: Address; size: bigint; givenTo: string; freedBy: string | null }

/** A moment when the program did not run. */
export interface ProgramStop {
  /** The number of the process that stopped. null: the program has only one. */
  process: number | null;
  stopped: string;
  /** Where it is in the open file. null: it is in another file, or the program ended. */
  address: Address | null;
  /** The first one is where the program is. */
  calls: StopCall[];
  /** The arguments and local variables of the first call with debug information. */
  variables: string[];
  registers: Pick<LiveValue, "label" | "value" | "meaning">[];
  /** The answer to each one of `reads`. */
  memory: MemoryAnswer[];
  /** What the instruction or the system call changed, for a stop at memory of `writes`. */
  written: Write | null;
  /** The block of `malloc` that a bad write or read is about. */
  block: StopBlock | null;
  /** The calls of the other threads, when a signal or the time stopped the program. */
  threads: string[];
  /** What the program wrote, in the last stop. */
  output: string[];
  /** What the program answered to each file of --send. Only the last stop has it. */
  answers: readonly (Heard & { port: number })[];
  /** Why there are no more stops, in the last one, when the program did not end. */
  notes: string[];
}

export interface RunLimits {
  /** Where to stop, and what the user called it. `address` null: a function of a library, such as `malloc` or `libc:malloc`. `isImport`: the address is only the code that jumps to the library. Without any, only a signal or the end stops it. */
  places: readonly { text: string; address: Address | null; isImport?: boolean }[];
  /** The system calls where to stop, by their numbers. */
  systemCalls?: readonly number[];
  /** The memory where a write stops it. */
  writes?: readonly WatchQuestion[];
  /** Also stop when something writes or reads outside of the blocks of `malloc`. */
  badUses?: ReadonlySet<HeapUse>;
  /** Which stops at `places`, `writes`, `badUses` and `systemCalls` to give. null: all of them. */
  condition: Condition | null;
  /** What to read at each stop. */
  reads: readonly MemoryQuestion[];
  stops: number;
  seconds: number;
}

const COLUMNS = 160;
/** A recursion without end has a thousand calls. The first ones and those that started it say the same. */
const FIRST_CALLS = 20;
const LAST_CALLS = 10;
const MAX_THREADS = 16;
const THREAD_CALLS = 8;
/** How long a server can take to stop the program and to describe it after the time of the user, in milliseconds. */
const MAX_SILENCE = 3000;

/** Runs a program from its start, and says what it had each time that it stopped. */
export async function runProgram(open: OpenImage, path: string, server: string | QemuProgram, findFile: FindFile, store: LibraryStore, limits: RunLimits, say: (text: string) => void): Promise<ProgramStop[] | { problem: string }> {
  let processes: Processes<NextStop> | null = null;
  let isLate = false;
  let isAnswered = false;
  const peerNotes: string[] = [];
  const answers: (Heard & { port: number })[] = [];
  const onWait = () => {
    if (isLate || !processes?.areRunning) return;
    isLate = isAnswered = true;
    processes.interrupt();
  };
  const started = await DebugSession.start(open, path, typeof server === "string" ? server : { ...server, onWait, onMet: (peer, how) => peerNotes.push(...peerNote(peer, how)), onHeard: ({ port }, all) => answers.push(...all.map((each) => ({ ...each, port }))) }, [], findFile, store, say);
  if ("problem" in started) return started;
  const { run } = started;
  processes = new Processes(run, (process) => nextStop(open, process, findFile, limits));
  const stops: ProgramStop[] = [];
  let end: "ended" | "silent" | "late" | null = null;
  let output: Pick<Output, "text" | "cutFrom"> = { text: "", cutFrom: null }; // a server can say more when gander ends the program
  let isGone = false;
  let isUncounted = false;
  const silent = Promise.withResolvers<"silent">();
  const timers: Timer[] = [];
  const missing = new Map<string, string>();
  let isCrashed = false;
  const places = new Map<string, string>();
  /** One text can have more than one place, such as the stubs of `wcslen` in a static program, and one of them is enough. */
  const gotTo = (at: Location) => {
    for (const [key, text] of places) if (text === places.get(keyOf(at))) missing.delete(key);
  };
  try {
    for (const { text, address, isImport = false } of limits.places) {
      const [, library, name] = /^([^:]+):([^:].*)$/.exec(text) ?? [];
      const inLibrary = address === null || isImport ? await run.findFunction(name ?? text, library ?? null) : null;
      // In the library, it also stops for the calls of other libraries. Without one place there, the calls of the program are what is left.
      const at = address !== null && (inLibrary === null || "problem" in inLibrary) ? { path, address } : inLibrary!;
      if ("problem" in at) return at;
      missing.set(keyOf(at), `get to ${text}`);
      places.set(keyOf(at), text);
      await run.setBreakpoint(at, true);
    }
    const { systemCalls = [], writes = [], badUses = new Set() } = limits;
    for (const wanted of writes) {
      if (!(await run.memoryStops.add(wanted))) return { problem: `this server cannot stop when something writes ${wanted.size} bytes at ${wanted.name}` };
      missing.set(writeKey(wanted.name), `write to ${wanted.name}`);
    }
    if (badUses.size > 0) {
      const watched = await run.memoryStops.addHeap(badUses);
      if (watched !== true) return watched;
      for (const use of badUses) missing.set(badKey(use), `${use} next to a block of malloc, or in one that is free`);
    }
    if (!(await run.stopAt(systemCalls, limits.condition))) return { problem: "this server cannot stop at system calls" };
    for (const call of systemCalls) missing.set(callKey(call), `get to syscall:${systemCallName(call)}`);
    const first = started.view.at && places.get(keyOf(started.view.at));
    if (first && await run.isWantedHere()) {
      gotTo(started.view.at!);
      stops.push(numbered({ ...await describe(run, await withNames(run, started.view, findFile), limits), stopped: `it got to ${first}` }, run));
    }
    timers.push(setTimeout(() => { isLate = true; processes.interrupt(); }, limits.seconds * 1000));
    timers.push(setTimeout(() => silent.resolve("silent"), limits.seconds * 1000 + MAX_SILENCE));
    while (stops.length < limits.stops && end === null) {
      const next = await Promise.race([processes.next(), silent.promise]);
      if (next === null || next === "silent") {
        end = next ?? "ended";
        break;
      }
      const { process, stop: found } = next;
      if ("problem" in found) return found;
      const { view } = found;
      if (view?.at) gotTo(view.at);
      if (view && found.stop.written) missing.delete(writeKey(found.stop.written.name));
      if (found.view?.at && found.stop.written === null && process.reason.kind === "breakpoint") found.stop.stopped = `it got to ${places.get(keyOf(found.view.at)) ?? hex(found.view.at.address)}`;
      if (process.reason.kind === "badUse") missing.delete(badKey(process.reason.how));
      if (process.reason.kind === "signal" && MEMORY_SIGNALS.has(process.reason.signal)) isCrashed = true;
      if (process.reason.kind === "entersSystem") missing.delete(callKey(process.reason.call));
      if (view === null || view.ended) {
        processes.ended(process);
        isUncounted ||= process.wanted.isUnknown;
        if (view === null && process === run && stops.length === 0) return { problem: `the connection ended${run.output.text === "" ? "" : `: ${run.output.text.trim()}`}` };
        if (view === null && process === run) isGone = true;
        // A process that the program made can end well, or start another program. That happens all the time.
        if (view !== null && (process === run || view.isBad)) stops.push(numbered(found.stop, process));
      } else if (isLate) {
        // All of them stop now. One has the place of a stop, and the others have one line each.
        const others = await Promise.race([processes.others(), silent.promise]);
        const all = [{ process, stop: found.stop, where: found.where }, ...(others === "silent" ? [] : others).flatMap(({ process, stop }) => ("stop" in stop && !stop.view.ended ? [{ process, stop: stop.stop, where: stop.where }] : []))];
        const main = all.find(({ process }) => process === run) ?? all[0]!;
        const lines = all.filter((each) => each !== main).map(({ process, stop, where }) => `process ${process.number}${after(where)}: ${stop.calls.slice(0, THREAD_CALLS).map(({ where }) => where).join(" < ")}`);
        stops.push({ ...numbered(main.stop, main.process), threads: [...main.stop.threads, ...lines] });
        end = "late";
      } else {
        stops.push(numbered(found.stop, process)); // after a signal it can go on, when it has a function for it
      }
      output = { ...run.output };
    }
  } finally {
    for (const timer of timers) clearTimeout(timer);
    await processes.stop();
  }
  const last = stops.at(-1);
  if (!last) return { problem: `the server did not answer after ${limits.seconds} s. --seconds gives it more` };
  if (end === "ended" || end === "silent") output = run.output;
  last.output = linesOf(output.text);
  last.answers = answers;
  if (end === "ended" && isGone) last.notes.push("the connection ended after this stop");
  else if (end === "silent") last.notes.push("the server did not answer after this stop");
  else if (end === "late") last.notes.push(isAnswered ? "gander ended it when it waited for more after its answer to --send" : `gander ended it after ${limits.seconds} s. --seconds gives it more`);
  else if (end === null) last.notes.push(`gander ended it at stop ${limits.stops}. --stops gives it more`);
  const { skipped, unread, all } = processes;
  if (skipped > 0) last.notes.push(`--if left out ${skipped} stops at the places of --at${unread > 0 ? `. In ${unread} of them, the process does not have the memory that it reads` : ""}`);
  if (isUncounted) last.notes.push("a process ended without a word, as SIGKILL does, so gander does not know how many stops --if left out there");
  else if (skipped === 0) for (const text of new Set(missing.values())) last.notes.push(`it did not ${text}`);
  if (skipped === 0 && isCrashed && limits.badUses?.size && [...limits.badUses].every((use) => missing.has(badKey(use)))) last.notes.push(crashNote(limits.badUses));
  last.notes.push(...cutNotes(output, server), ...peerNotes, ...startedNotes(all));
  return all.length > 1 ? stops : stops.map((stop) => ({ ...stop, process: null }));
}

const numbered = (stop: ProgramStop, process: DebugSession): ProgramStop => ({ ...stop, process: process.number });

/** `view` null: the server is gone. `where`: what `inSystemText` says of a process that the time stopped. */
type NextStop = { view: null } | { view: RunView; stop: ProgramStop; where?: string | null } | { problem: string };

/** Runs until the next stop. `view` null: the server is gone. */
async function nextStop(open: OpenImage, run: DebugSession, findFile: FindFile, limits: RunLimits): Promise<NextStop> {
  const view = await run.resume({ kind: "run" });
  if (view === null) return { view };
  if ("problem" in view) return view;
  const named = await withNames(run, view, findFile);
  const stop = await describe(run, named, limits);
  if (view.ended) return { view, stop };
  const { kind } = run.reason;
  const { places, systemCalls = [], writes = [], badUses = new Set() } = limits;
  // The registers of a place mean nothing where the time stopped the program.
  if (kind === "interrupted" && (places.length + systemCalls.length + writes.length > 0 || badUses.size > 0)) {
    stop.stopped += ", and not by --at";
    stop.memory = stop.memory.filter(({ problem }) => problem === null);
  }
  const where = kind === "interrupted" ? inSystemText(await run.inSystem(named.calls)) : null;
  if (where !== null) {
    stop.stopped = `it was stopped, and it ${where}`;
    stop.registers = []; // those of a call that waits say nothing
  }
  if (kind === "writes") {
    stop.written = await run.finishWrite();
    if (stop.written) stop.stopped = `${stop.written.call === null ? "it writes" : `the call ${systemCallName(stop.written.call)} of the system wrote`} ${stop.written.name}`;
  }
  const { reason } = run;
  if (reason.kind === "signal" && MEMORY_SIGNALS.has(reason.signal)) stop.notes.push(...await badReturnNote(run, view), ...await globalNote(open, run, view));
  if (reason.kind === "signal") stop.notes.push(...await canaryNote(open, run, view));
  if (view.isBad || kind === "interrupted") stop.threads = await otherThreads(run, view);
  return { view, stop, where };
}

const badKey = (use: HeapUse) => `bad ${use}`;

const writeKey = (name: string) => `write to ${name}`;

const callKey = (call: number) => `system call ${call}`;

/** One line for each thread that did not stop, with its calls: a program that hangs can wait for another thread. */
async function otherThreads(run: DebugSession, { threads }: RunView): Promise<string[]> {
  const others = threads.filter(({ isActive }) => !isActive);
  const lines: string[] = [];
  for (const { id, name } of others.slice(0, MAX_THREADS)) {
    const view = await run.selectThread(id);
    if (view === null || "problem" in view) continue;
    const where = inSystemText(await run.inSystem(view.calls));
    lines.push(`${/^\d+$/.test(name) ? `thread ${name}` : name}${after(where)}: ${view.calls.slice(0, THREAD_CALLS).map(({ where }) => where).join(" < ")}`);
  }
  return others.length > MAX_THREADS ? [...lines, `(${others.length - MAX_THREADS} more threads)`] : lines;
}

const after = (where: string | null | undefined) => (where ? ` ${where}` : "");

const inSystemText = (found: InSystem) => found && ("waitsFor" in found ? `waits for ${found.waitsFor}` : `is in the call ${found.call} of the system`);

/** Gets the files of the libraries that have a call, for the names of their functions. */
async function withNames(run: DebugSession, view: RunView, findFile: FindFile): Promise<RunView> {
  const missing = new Set(view.calls.flatMap(({ at, module }) => (at === null && module ? [basename(module.path)] : [])));
  const found = await Promise.all([...missing].map((name) => run.getLibrary(name)));
  return (found.some((file) => file !== null) ? await run.look(findFile) : null) ?? view;
}

async function describe(run: DebugSession, view: RunView, { reads }: RunLimits): Promise<ProgramStop> {
  const known = view.ended ? -1 : await firstWithVariables(run, view);
  const variables = known < 0 ? [] : (await run.variables({ call: known, opened: [], columns: COLUMNS })) ?? [];
  return {
    process: null,
    stopped: view.stopped,
    address: view.at && view.at.path === run.path ? view.at.address : null,
    calls: withoutMiddle(view.calls.map(({ where, at }) => ({ where, address: at && at.address }))),
    variables: variables.map(({ text }) => text.map(({ text }) => text).join("")),
    registers: view.registers.filter(({ label, value }) => value !== "" && !label.startsWith("xmm")).map(({ label, value, meaning }) => ({ label, value, meaning })),
    memory: view.ended ? [] : await Promise.all(reads.map((read) => run.read(read))),
    written: null,
    block: run.reason.kind === "badUse" ? blockOf(run, run.reason.block) : null,
    threads: [],
    output: [],
    answers: [],
    notes: [],
  };
}

const blockOf = (run: DebugSession, block: KnownBlock | null): StopBlock | null =>
  block && { at: block.at, size: block.size, givenTo: run.textOf(block.givenTo), freedBy: block.freedBy && run.textOf(block.freedBy) };

const withoutMiddle = (calls: StopCall[]) =>
  calls.length <= FIRST_CALLS + LAST_CALLS + 1 ? calls : [...calls.slice(0, FIRST_CALLS), { where: `(${calls.length - FIRST_CALLS - LAST_CALLS} more calls)`, address: null }, ...calls.slice(-LAST_CALLS)];

async function firstWithVariables(run: DebugSession, { calls }: RunView): Promise<number> {
  for (const call of calls.keys()) if (await run.variables({ call, opened: [], columns: COLUMNS })) return call;
  return -1;
}
