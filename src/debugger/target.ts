import type { Address, Channel } from "../shared/index.ts";
import { Connection } from "./gdb/connection.ts";
import { EmulatorControl } from "./gdb/emulatorControl.ts";
import { readFile } from "./gdb/files.ts";
import { readObject } from "./gdb/object.ts";
import { readRegisterPlaces, type RegisterPlace } from "./gdb/registers.ts";
import { ProcessRegions } from "./gdb/regions.ts";
import { readThreads, type Thread } from "./gdb/threads.ts";
import { type HeapUse, parseStop, type Stop } from "./stop.ts";

/** gdbserver ends when an answer would be longer than a packet of it, which has two letters for each byte. */
const MAX_READ = 0x2000;
const MAX_WRITE = 2 ** 20;
/** How many places of the heap to say together. Each one has up to 40 letters, and a packet of QEMU 4096. */
const HEAP_PARTS = 80;

const hexByte = (value: number) => value.toString(16).padStart(2, "0");

/** In the order of `HeapKind` in our QEMU. `usableSize`: after it, the program can use all the bytes of its result. `other`: it only changes what is free, such as `malloc_trim`. */
const HEAP_FUNCTIONS = ["malloc", "calloc", "realloc", "alignedAlloc", "posixMemalign", "free", "usableSize", "other"] as const;
/** Those that use memory of the program, also in the order of `HeapKind`. `find` is `memchr`, and `textFind` is `strchr`. */
const MEMORY_FUNCTIONS = [
  "copy", "set", "compare", "find", "findLast", "findAlways", "text", "textLimit", "textFind", "textSearch", "textSpan", "textSpanNot",
  "textCompare", "textCompareLimit", "textCompareCase", "textCompareCaseLimit", "textCopy", "textCopyLimit", "textAdd", "textAddLimit",
] as const;
const KINDS: readonly string[] = [...HEAP_FUNCTIONS, ...MEMORY_FUNCTIONS];
export type HeapFunctionKind = (typeof HEAP_FUNCTIONS)[number];
export type MemoryFunctionKind = (typeof MEMORY_FUNCTIONS)[number];
/** The code of a heap, and of what uses its blocks. `functions`: where each one starts. `width`: how many bytes a letter has. `own`: other code of it, which can use any block. */
export interface HeapCode { functions: readonly { kind: HeapFunctionKind | MemoryFunctionKind; at: Address; width?: 1 | 4 }[]; own: readonly { start: Address; end: Address }[] }

/** The bytes of each register by its name, such as `rax`. The least significant byte is the first. */
export type RegisterValues = ReadonlyMap<string, Uint8Array>;

/** Something that runs and can be controlled. All its addresses are those that the program sees. */
export class Target {
  readonly emulator: EmulatorControl;

  private constructor(
    private readonly connection: Connection, private readonly places: readonly RegisterPlace[],
    /** Why the program did not run when the connection started. */
    readonly start: Stop,
    /** How many bytes of memory to ask for together. */
    private readonly maxRead: number,
    /** QEMU can step the instruction of a breakpoint while the breakpoint is there. Others need it to go away, and then another thread can miss it. */
    readonly stepsBreakpoints: boolean,
  ) {
    this.emulator = new EmulatorControl(connection, (name) => this.numberOf(name));
  }

  static async connect(channel: Channel): Promise<Target> {
    const connection = new Connection(channel);
    await connection.stopConfirmations();
    // gdbserver only describes all the registers with xmlRegisters, and it ends when nobody asked before where the program is.
    const features = await connection.ask("qSupported:swbreak+;hwbreak+;qXfer:features:read+;xmlRegisters=i386");
    const start = parseStop(await connection.ask("?"));
    // An answer has two letters for each byte. QEMU gives an error when it does not fit.
    const packetSize = parseInt(/PacketSize=([0-9a-f]+)/i.exec(features)?.[1] ?? "", 16) || Infinity;
    const isQemu = (await connection.ask("qqemu.sstepbits")) !== "";
    return new Target(connection, await readRegisterPlaces(connection), start, Math.min(MAX_READ, Math.floor(packetSize / 2)), isQemu);
  }

  /** Lets the program have these signals without a stop. The numbers are those of GDB. */
  async ignoreSignals(signals: readonly number[]): Promise<void> {
    await this.connection.ask(`QPassSignals:${signals.map((signal) => signal.toString(16)).join(";")}`);
  }

  /** Stops before and after these system calls, by their numbers. false: the target cannot. */
  async stopAtCalls(calls: Iterable<number>): Promise<boolean> {
    return (await this.connection.ask(`QCatchSyscalls:${[1, ...calls].map((call) => call.toString(16)).join(";")}`)) === "OK";
  }

  /** Bytes that the target has about the process, such as "auxv" and "siginfo". They are empty when it does not have them. */
  async about(kind: "auxv" | "siginfo" | "libraries-svr4"): Promise<Uint8Array> {
    return Buffer.from(await readObject(this.connection, kind), "latin1");
  }

  /** false: the target started the program. */
  async wasRunning(): Promise<boolean> {
    return (await this.connection.ask("qAttached")) === "1";
  }

  /** Ends the program. */
  kill(): void {
    this.connection.ask("k").catch(() => {}); // the target ends too, and does not have to answer
  }

  /** Leaves the program, which goes on without anyone. */
  async detach(): Promise<void> {
    await this.connection.ask("D");
  }

  /** Reads a file of the computer where the process is. null: the target cannot. */
  readFile(path: string): Promise<Uint8Array<ArrayBuffer> | null> {
    return readFile(this.connection, path);
  }

  threads(): Promise<Thread[]> {
    return readThreads(this.connection);
  }

  /** The registers are those of this thread until the program runs. false: it is gone. */
  async select(thread: string): Promise<boolean> {
    return (await this.connection.ask(`Hg${thread}`)) === "OK";
  }

  /** The registers of the thread that stopped, or of the selected one. */
  async registers(): Promise<RegisterValues> {
    return this.registersIn(Uint8Array.fromHex(await this.connection.ask("g")));
  }

  /** Reads the bytes of all of them. */
  registersIn(bytes: Uint8Array): RegisterValues {
    return new Map(this.places.map(({ name, offset, size }) => [name, bytes.subarray(offset, offset + size)]));
  }

  /** One that is empty in `registers`, because QEMU does not send all of them together. null: the target does not give it. */
  async register(name: string): Promise<Uint8Array | null> {
    const place = this.places.find((place) => place.name === name);
    const answer = place ? await this.connection.ask(`p${place.number.toString(16)}`) : "";
    return place && answer.length === 2 * place.size ? Uint8Array.fromHex(answer) : null;
  }

  /** `name` is one of `registers`. false: the target does not change it. */
  async setRegister(name: string, value: Uint8Array): Promise<boolean> {
    const answer = await this.connection.ask(`P${this.numberOf(name).toString(16)}=${value.toHex()}`);
    if (answer !== "") return answer === "OK";
    // gdbserver only takes all of them together.
    const all = Uint8Array.fromHex(await this.connection.ask("g"));
    all.set(value, this.places.find((place) => place.name === name)!.offset);
    return (await this.connection.ask(`G${all.toHex()}`)) === "OK";
  }

  private numberOf(register: string): number {
    return this.places.find(({ name }) => name === register)!.number;
  }

  /** null: some of the memory does not exist. */
  async read(at: Address, size: number): Promise<Uint8Array | null> {
    const answers: Promise<string>[] = [];
    for (let start = 0; start < size; start += this.maxRead) answers.push(this.connection.ask(`m${(at + BigInt(start)).toString(16)},${Math.min(size - start, this.maxRead).toString(16)}`));
    const answer = (await Promise.all(answers)).join("");
    return answer.length === 2 * size ? Uint8Array.fromHex(answer) : null;
  }

  /** false: the target does not change some of the memory. */
  async write(at: Address, bytes: Uint8Array): Promise<boolean> {
    const answers: Promise<string>[] = [];
    for (let start = 0; start < bytes.length; start += MAX_WRITE) {
      const part = bytes.subarray(start, start + MAX_WRITE);
      const place = `${(at + BigInt(start)).toString(16)},${part.length.toString(16)}`;
      // QEMU only takes the bytes as text.
      answers.push(this.connection.ask(`X${place}:`, part).then((answer) => (answer === "" ? this.connection.ask(`M${place}:${part.toHex()}`) : answer)));
    }
    return (await Promise.all(answers)).every((answer) => answer === "OK");
  }

  /** The memory of a process of Linux. */
  regionsOf(process: number): ProcessRegions {
    return new ProcessRegions(this.connection, process);
  }

  async setBreakpoint(at: Address, isOn: boolean): Promise<void> {
    await this.connection.ask(`${isOn ? "Z" : "z"}0,${at.toString(16)},1`);
  }

  /** The breakpoints only stop the program when this code of `encode` is true. `hits`: how many times it got to them until now. null: all of them stop it. false: the target cannot. Only the QEMU of gander can. */
  async stopWhen(condition: { code: Uint8Array; hits: number } | null): Promise<boolean> {
    const answer = await this.connection.ask(`QGander.if:${condition === null ? "" : `${condition.hits.toString(16)};${condition.code.toHex()}`}`);
    if (answer !== "OK" && answer !== "") throw new Error(`QEMU does not understand the condition: ${answer}`);
    return answer === "OK";
  }

  /** Stops when something writes there. false: the target cannot. */
  async watchWrites(at: Address, size: number): Promise<boolean> {
    return (await this.connection.ask(`Z2,${at.toString(16)},${size.toString(16)}`)) === "OK";
  }

  /** Stops when something writes or reads outside of the blocks that these functions give, once for each instruction and block. false: the target cannot. Only the QEMU of gander can. */
  async stopAtBadUses({ functions, own }: HeapCode, uses: ReadonlySet<HeapUse>): Promise<boolean> {
    const parts = [...functions.map(({ kind, at, width }) => `${KINDS.indexOf(kind)},${at.toString(16)}${width === 4 ? ",4" : ""}`), ...own.map(({ start, end }) => `c,${start.toString(16)},${end.toString(16)}`), `${uses.has("write") ? "w" : ""}${uses.has("read") ? "r" : ""}`];
    const answers: Promise<string>[] = [];
    for (let i = 0; i < parts.length; i += HEAP_PARTS) answers.push(this.connection.ask(`QGander.heap:${parts.slice(i, i + HEAP_PARTS).join(";")}`));
    return (await Promise.all(answers)).every((answer) => answer === "OK");
  }

  /** The instruction did not write yet. A processor stops after it. */
  get stopsBeforeWrites(): boolean {
    return this.stepsBreakpoints;
  }

  /** Runs until something stops it. `signals`: those that threads get first. */
  run(signals: ReadonlyMap<string, number> = new Map()): Promise<Stop> {
    return this.resume(signals.size === 0 ? "c" : `vCont;${[...signals].map(([thread, signal]) => `C${hexByte(signal)}:${thread};`).join("")}c`);
  }

  /** `thread`: the only one that runs. */
  step(thread: string | null = null, signal: number | null = null): Promise<Stop> {
    return this.resume(thread === null ? "s" : `vCont;${signal === null ? "s" : `S${hexByte(signal)}`}:${thread}`);
  }

  stepBack(): Promise<Stop> {
    return this.resume("bs");
  }

  /** Goes back to where the program was after so many steps. Only the emulator of gander can. */
  goBackTo(steps: number): Promise<Stop> {
    return this.resume(`QGander.back:${steps.toString(16)}`);
  }

  /** Stops what `run` started. Its promise says where. */
  interrupt(): void {
    this.connection.interrupt();
  }

  close(): void {
    this.connection.close();
  }

  private async resume(how: string): Promise<Stop> {
    return parseStop(await this.connection.ask(how));
  }
}
