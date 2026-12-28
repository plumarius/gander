import { basename } from "node:path";
import type { CoreDump, CoreModule, Frame, Module, Signal, Stack } from "../../../loaders/index.ts";
import { hex } from "../../../shared/index.ts";
import type { ModuleFiles } from "./moduleFiles.ts";
import { type RulesAt, type UnwoundFrame, unwind } from "./unwind.ts";

const SIGNALS: Record<number, string> = {
  3: "SIGQUIT", 4: "SIGILL", 5: "SIGTRAP", 6: "SIGABRT", 7: "SIGBUS", 8: "SIGFPE", 9: "SIGKILL", 11: "SIGSEGV", 13: "SIGPIPE", 15: "SIGTERM", 19: "SIGSTOP", 24: "SIGXCPU", 25: "SIGXFSZ", 31: "SIGSYS",
};

/** What the calls of a process that does not run need. */
export type StoppedProcess = Pick<CoreDump, "moduleAt" | "read">;

/** The calls of each thread. `files`: those of the modules, already loaded. */
export function coreStacks(core: CoreDump, files: ModuleFiles): Stack[] {
  return core.threads.map(({ id, registers }, i) => {
    const { frames, missing } = readFrames(core, registers, files);
    const about = i === 0 && core.signal ? signalText(core.signal) : `thread ${id}`;
    return { title: about + missingText(missing), frames };
  });
}

/** `missing`: the module whose file has the next calls. */
export interface Calls {
  frames: readonly Frame[];
  /** What the registers were in each one. */
  states: readonly UnwoundFrame[];
  missing: CoreModule | null;
}

/** The calls of a thread. `registers`: with the numbers of DWARF. */
export function readFrames(process: StoppedProcess, registers: readonly bigint[], files: ModuleFiles): Calls {
  const rulesAt: RulesAt = (pc) => {
    const module = process.moduleAt(pc);
    if (!module) return "notCode";
    const rules = files.rulesOf(module);
    return rules?.unwindInfo.frameAt(pc - module.start + rules.start) ?? "unknown";
  };
  const nameAt = (pc: bigint) => {
    const module = process.moduleAt(pc);
    if (!module) return null;
    const file = files.of(module);
    return file?.symbolAt(pc - module.start + file.start)?.sourceName ?? null;
  };
  const load = (at: bigint) => {
    const bytes = process.read(at, 8);
    return bytes.length < 8 ? null : new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true);
  };
  const { frames, endedAt } = unwind(registers, load, rulesAt);
  const last = endedAt === null ? null : process.moduleAt(endedAt);
  return {
    states: frames,
    missing: last && !files.of(last) ? last : null,
    frames: frames.map(({ pc, isExact }, index): Frame => ({ index, pc, isExact, name: (isExact ? null : nameAt(pc - 1n)) ?? nameAt(pc), nameOffset: null, module: describe(process, pc), source: null })),
  };
}

function describe(process: StoppedProcess, pc: bigint): Module | null {
  const module = process.moduleAt(pc);
  return module && { path: module.path, buildId: module.buildId, offset: { from: "memory", value: pc - module.start } };
}

/** The end of a text about the calls. */
export const missingText = (missing: CoreModule | null) => (missing ? `. The next calls need the file ${basename(missing.path)}` : "");

/** Such as `SIGSEGV at 0x10, which is not in memory`. */
export function signalText({ number, code, address }: Signal): string {
  const name = SIGNALS[number] ?? `signal ${number}`;
  if (address === null) return name;
  const why = name !== "SIGSEGV" ? "" : code === 1 ? ", which is not in memory" : code === 2 ? ", which does not allow it" : "";
  return `${name} at ${hex(address)}${why}`;
}
