import { type Address, address } from "../shared/index.ts";

/** Memory that the program got from `malloc`. */
export interface HeapBlock { at: Address; size: bigint; isFree: boolean }

/** `givenTo` and `freedBy`: where the calls of `malloc` and `free` return. `freedBy` null: it is not free. */
export interface KnownBlock extends HeapBlock { givenTo: Address; freedBy: Address | null }

/** What a program can do with memory of the heap. */
export type HeapUse = "read" | "write";

/** Why a program does not run now. */
export type StopReason =
  /** One instruction ran, or the last step back got here. */
  | { kind: "step" }
  | { kind: "breakpoint" }
  /** The user stopped it. */
  | { kind: "interrupted" }
  /** An instruction uses memory in a way that it cannot. */
  | { kind: "badAccess"; how: "read" | "write" | "execute"; address: Address }
  /** The program gave this address to `free` or `realloc`, and it is not of memory that it has. */
  | { kind: "badFree"; address: Address }
  /** The program uses more memory than the emulator gives. */
  | { kind: "outOfMemory" }
  | { kind: "division" }
  | { kind: "systemCall" }
  | { kind: "notInstruction" }
  /** It is an instruction, but this target cannot run it. */
  | { kind: "notSupported" }
  /** `signal` has the number that GDB gives it, which is not always the one of the system. */
  | { kind: "signal"; signal: number }
  | { kind: "exited"; code: number }
  /** The process runs another program now, from its first instruction. */
  | { kind: "exec"; path: string }
  /** The program asks the system for something, or comes back from it. `call`: the number of what it asks. Only with `Target.stopAtCalls`. */
  | { kind: "entersSystem" | "leavesSystem"; call: number }
  /** Something writes to the memory of `Target.watchWrites`. `call`: the system call that wrote it. null: an instruction. */
  | { kind: "writes"; address: Address; call: number | null }
  /** Something writes or reads outside of the blocks of the heap, or in one that is free. Only with `Target.stopAtBadUses`. `size`: how many bytes of it, from `address`. `block`: the nearest one. `call`: as in `writes`. */
  | { kind: "badUse"; how: HeapUse; address: Address; size: number; block: KnownBlock | null; call: number | null }
  /** A signal ended the program. */
  | { kind: "killed"; signal: number };

/** What a target did with the condition of `Target.stopWhen` since the stop before this one. */
export interface Checked {
  /** How many times the process got to a breakpoint and went on. */
  leftOut: number;
  /** How many of these needed memory that the process does not have. */
  unread: number;
  /** How many times it got to a breakpoint since the start, with those that threads did not tell yet. */
  hits: number;
  /** Which one of these times stopped it. null: it stopped for another reason. */
  hit: number | null;
}

export interface Stop {
  reason: StopReason;
  /** null: the target checked no condition. */
  checked: Checked | null;
  /** How many instructions ran since the start. null: the target does not count them. */
  steps: number | null;
  /** The one that stopped, in the words of the target. null: it does not say it. */
  thread: string | null;
  /** The next instruction, and the top of the stack. null: the target does not say them before someone asks. */
  place: { pc: Address; stack: Address } | null;
}

/** The numbers of rsp and rip, in hexadecimal. A target sends them with the stop because most debuggers need them. */
const STACK_POINTER = "07";
const INSTRUCTION = "10";
const INTERRUPT = 2;
const TRAP = 5; // and 0 when it stopped only because the target took control of it

/** Reads the answer that a target gives when it stops, such as `T05thread:1;`. */
export function parseStop(text: string): Stop {
  const signal = parseInt(text.slice(1, 3), 16);
  const fields = new Map(text.slice(3).split(";").map((field) => field.split(":", 2) as [string, string]));
  const checked = checkedIn(fields.get("gander.if"));
  if (text.startsWith("W")) return { reason: { kind: "exited", code: signal }, checked, steps: null, thread: null, place: null };
  if (text.startsWith("X")) return { reason: { kind: "killed", signal }, checked, steps: null, thread: null, place: null };
  const steps = fields.get("gander.steps");
  const [pc, stack] = [fields.get(INSTRUCTION), fields.get(STACK_POINTER)];
  return { reason: describeReason(signal, fields), checked, steps: steps === undefined ? null : parseInt(steps, 16), thread: fields.get("thread") ?? null, place: pc && stack ? { pc: addressIn(pc), stack: addressIn(stack) } : null };
}

function checkedIn(text: string | undefined): Checked | null {
  if (text === undefined) return null;
  const [leftOut, unread, hits, hit] = text.split(",").map((digits) => parseInt(digits, 16));
  return { leftOut: leftOut!, unread: unread!, hits: hits!, hit: hit ?? null };
}

/** The bytes of a register, from the least significant one. */
const addressIn = (bytes: string) => address(BigInt(`0x${Uint8Array.fromHex(bytes).reverse().toHex()}`));

/** Our emulator says exactly what happened. Other targets only give the signal. */
function describeReason(signal: number, fields: ReadonlyMap<string, string>): StopReason {
  const reason = fields.get("gander.reason");
  switch (reason) {
    case "read": case "write": case "execute":
      return { kind: "badAccess", how: reason, address: address(BigInt(`0x${fields.get("gander.address")}`)) };
    case "free": return { kind: "badFree", address: address(BigInt(`0x${fields.get("gander.address")}`)) };
    case "memory": return { kind: "outOfMemory" };
    case "step": case "breakpoint": case "interrupted": case "division": case "systemCall": case "notInstruction": case "notSupported":
      return { kind: reason };
  }
  const program = fields.get("exec");
  if (program !== undefined) return { kind: "exec", path: Buffer.from(program, "hex").toString() };
  const returned = fields.get("syscall_return");
  const call = returned === undefined ? null : parseInt(returned, 16);
  for (const [field, how] of [["gander.heap", "write"], ["gander.read", "read"]] as const) {
    const bad = fields.get(field)?.split(",").map((digits) => BigInt(`0x${digits}`));
    if (!bad) continue;
    const [at, size, start, blockSize, isFree, givenTo, freedBy] = bad;
    const block = start === undefined ? null : { at: address(start), size: blockSize!, isFree: isFree === 1n, givenTo: address(givenTo!), freedBy: isFree === 1n ? address(freedBy!) : null };
    return { kind: "badUse", how, address: address(at!), size: Number(size), block, call };
  }
  const written = fields.get("watch");
  if (written !== undefined) return { kind: "writes", address: address(BigInt(`0x${written}`)), call };
  for (const [field, kind] of [["syscall_entry", "entersSystem"], ["syscall_return", "leavesSystem"]] as const) {
    const call = fields.get(field);
    if (call !== undefined) return { kind, call: parseInt(call, 16) };
  }
  if (fields.has("swbreak") || fields.has("hwbreak")) return { kind: "breakpoint" };
  return signal === TRAP || signal === 0 ? { kind: "step" } : signal === INTERRUPT ? { kind: "interrupted" } : { kind: "signal", signal };
}
