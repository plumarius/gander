import { basename } from "node:path";
import type { HeapUse, Met, Peer } from "../../debugger/index.ts";
import { address, hex } from "../../shared/index.ts";
import type { RunView } from "../run/run.ts";
import { integerOf } from "../run/integers.ts";
import type { DebugSession } from "./debugSession.ts";
import type { MemoryQuestion } from "./readMemory.ts";
import type { Place } from "./stopPoints.ts";

const MAX_STARTED = 16;
const POINTER = 8;

/** What `ret` took from the stack to get where the process is. */
const LAST_POPPED: MemoryQuestion = { text: "rsp-8", at: { kind: "calculate", operator: "-", left: { kind: "register", name: "rsp", first: 0, size: POINTER }, right: { kind: "constant", value: BigInt(POINTER) } }, size: { kind: "constant", value: BigInt(POINTER) }, isCode: false, file: null };

/** The process is where there is no code because something wrote over the address where a function returns. Then its calls are lost too. */
export async function badReturnNote(run: Pick<DebugSession, "read">, { calls: [first] }: RunView): Promise<string[]> {
  if (!first || first.module !== null) return [];
  const { address: at, bytes } = await run.read(LAST_POPPED);
  if (at === null || bytes?.length !== POINTER || hex(address(integerOf(bytes))) !== first.where) return [];
  return [`a function returned to ${first.where}, because something wrote over its return address at ${hex(at)}. The last stop of --at write:${hex(at)}:${POINTER} --stops 1000 before the crash shows what did it`];
}

export function peerNote({ kind, port }: Peer, how: Met): string[] {
  if (how === "met") return [];
  if (how === "alone") return [kind === "send" ? `nobody got the file of --send: nothing listened at the port ${port}, or the run ended right then` : `nobody got the file of --serve: nothing connected to 127.0.0.1:${port}`];
  if (how === "otherToo") return [`the port ${port} listens with UDP and TCP, and the file of --send went with UDP. --send tcp:${port}=... sends it with TCP`];
  return [`nobody got the file of --${kind} for the port ${port}: ${how.problem}`];
}

/** `text`: what the user called the place. */
export function sharedNote(text: string, { path, others }: Place): string {
  const names = others.join(" and ");
  return `${basename(path)} runs ${names} with the same code, so a stop at ${text} can be a call to ${names}`;
}

/** Which programs the processes started with `exec`, each one with how many times. */
export function startedNotes(all: readonly DebugSession[]): string[] {
  const times = new Map<string, number>();
  for (const { started } of all) for (const path of started) times.set(path, (times.get(path) ?? 0) + 1);
  const notes = [...times].map(([path, count]) => `it started ${path}${count > 1 ? ` ${count} times` : ""}`);
  return notes.length > MAX_STARTED ? [...notes.slice(0, MAX_STARTED), `it started ${notes.length - MAX_STARTED} more programs`] : notes;
}

/** What can be the cause of a crash when there was none of `uses`. */
export function crashNote(uses: ReadonlySet<HeapUse>): string {
  const other = uses.size > 1 ? null : uses.has("write") ? "read" : "write";
  return `the crash can still come from one with an offset that is too large, because gander only sees those next to a block of malloc, and not those past a variable or an array of the stack${other ? `. Or from a bad ${other}: --at bad-${other} sees those` : ""}`;
}
