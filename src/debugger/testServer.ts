import { join } from "node:path";

const FIXTURES = join(import.meta.dir, "../../tests/fixtures/debugger");
export const PROGRAM = join(FIXTURES, "program");
/** It has no libc, and its functions write their arguments on the stack first. */
export const SMALL = join(FIXTURES, "small");
/** The same, with signals, and it kills itself. */
export const SIGNALS = join(FIXTURES, "signals");
/** Two threads get to its function `work` at the same moment, four times each. */
export const RACING = join(FIXTURES, "racing");
/** It makes other processes. It has debug information. */
export const FORKS = join(FIXTURES, "forks");
/** It does what services do, such as to close all its descriptors. It has debug information. */
export const SERVICE = join(FIXTURES, "service");
/** It starts itself again with `exec`, in many ways. It has debug information. */
export const STARTER = join(FIXTURES, "starter");
export const LEAVES = join(FIXTURES, "leaves");
export const FAMILY = join(FIXTURES, "family");
/** It writes to its variables in many ways. It has debug information. */
export const WRITES = join(FIXTURES, "writes");
/** It writes to the heap in good and bad ways. It has debug information. */
export const HEAP = join(FIXTURES, "heap");
/** It writes to a variable three times, without libc. It has debug information. */
export const STORES = join(FIXTURES, "stores");
/** It answers at the port 8080, and never ends. It has debug information. */
export const SERVER = join(FIXTURES, "server");
/** It talks with UDP, as a server or as a client. It has debug information. */
export const NETWORK = join(FIXTURES, "network");
/** It moves data that is in several pieces of memory. It has debug information. */
export const PIECES = join(FIXTURES, "pieces");
/** It returns to a bad address, or calls one. */
export const RETURNS = join(FIXTURES, "returns");
/** It crashes after an index that is too large, in a table or in the stack, or with a null pointer. */
export const OVERFLOWS = join(FIXTURES, "overflows");
/** It writes 20000 bytes, and then it crashes, or waits when it has an argument. It has debug information. */
export const LOUD = join(FIXTURES, "loud");
/** It frees the same memory twice. */
export const CRASH = join(FIXTURES, "crash");

/** It gets to its functions many times, with other values each time. It has debug information. */
export const CONDITIONS = join(FIXTURES, "conditions");

/** Such as `ssh linux`, to record the sessions again. */
const machine = process.env.GANDER_RECORD;
const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** QEMU, in the folder with the programs. */
export const qemu = (program: string) => `qemu-x86_64 -L /usr/x86_64-linux-gnu -g /tmp/gander ./${program} >&2 & sleep 1; exec socat - UNIX:/tmp/gander`;

/** The command that debugs the program: what gdbserver answered once, or a real one that is recorded. `log`: the file for what it is asked. */
export function serverCommand(session: string, log: string, remote = `env -i gdbserver - ./program ${session.startsWith("start") ? "" : session[0]}`): string {
  const recording = join(FIXTURES, `${session}.json`);
  const run = (script: string, ...more: string[]) => ["bun", join(FIXTURES, script), recording, log, ...more].map(quote).join(" ");
  return machine === undefined ? run("replay.ts") : run("record.ts", `${machine} ${quote(remote)}`);
}
