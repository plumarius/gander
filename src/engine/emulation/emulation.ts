import { type RegisterValues, type Stop as TargetStop, type StopReason, Target } from "../../debugger/index.ts";
import { startEmulator } from "../../emulator/index.ts";
import type { Import } from "../../loaders/index.ts";
import { type Address, address, hex } from "../../shared/index.ts";
import { conventionAt } from "../inference/convention.ts";
import type { OpenImage } from "../openImage.ts";
import { integerBytes, readInteger } from "../run/integers.ts";
import { registerValue } from "../run/liveValues.ts";
import type { FuzzArgument } from "./argument.ts";
import { EMPTY_REGISTERS, prepareCall, type SizePlace } from "./call.ts";
import { type FailedConstructor, runConstructors } from "./constructors.ts";
import type { EmulatedFile, ProgramFile } from "./emulatedFile.ts";
import { placeHooks } from "./hooks.ts";
import { HEAP, importIndex, isInLibc, LIBC, RETURN, STACK, STACK_SIZE, STACK_TOP } from "./layout.ts";
import { type GivenMemory, placeMemory, placeOf } from "./givenMemory.ts";
import { type GivenSystem, giveSystem } from "./givenSystem.ts";
import { addGoroutine, loadProgram } from "./loadProgram.ts";
import { placesOf } from "./linker.ts";
import { findUnknown } from "./unknownFunction.ts";
import { JUMP_NAME, loadLibc } from "./ownLibc.ts";
import { placeFiles } from "./placeFiles.ts";
import type { Setting } from "./setting.ts";
import type { EmulationStop } from "./stop.ts";

export interface EmulationOptions extends GivenSystem {
  settings?: readonly Setting[];
  /** The program and its libraries, in the order in which the system looks for a name. One of them has the function. Without it, there is only that file. */
  files?: readonly ProgramFile[];
}

/** A function of our libc that runs in the place of an import. `registers`: those that the program had when it called it, and `steps`, how many instructions it ran before. */
interface LibcCall { import: Import; registers: RegisterValues; stack: bigint; steps: number }

const MAX_TIMER = 2 ** 31 - 1; // milliseconds, which are 24 days
/** The size of the instruction `syscall`. */
const SYSTEM_CALL_SIZE = 2n;
const DATA = { read: true, write: true, execute: false };

/** One function that runs in the emulator. Addresses are those that the function sees, and `toImage` gives the ones of the file. */
export class Emulation {
  steps = 0;
  stop: EmulationStop = { kind: "step" };
  /** The user asked to stop, which must also work between two runs, and before the first one. Who asks for something new clears it. */
  isInterrupted = false;
  private readonly breakpoints = new Set<Address>();
  /** The bytes that the function can change in the image and in the thread variables, before it runs. */
  writable: readonly { at: Address; bytes: Uint8Array }[] = [];
  failedConstructors: readonly FailedConstructor[] = [];

  private constructor(
    readonly target: Target,
    /** The one of the function. */
    private readonly own: EmulatedFile,
    /** The program and its libraries, in the order in which the system looks for a name. */
    readonly files: readonly EmulatedFile[],
    /** What the user gave. */
    readonly memory: readonly GivenMemory[],
    /** What the program can ask for and no file has, in the order of `importAddress`. */
    readonly imports: readonly Import[],
    /** Where a fuzzer writes how many bytes it gives. */
    readonly sizes: readonly SizePlace[],
    /** The functions of the files that do not run, because the emulator does something else there. */
    readonly replaced: ReadonlyMap<Address, Import>,
    /** The last instruction of `longjmp`, when the stack is already the one of `setjmp`. */
    private readonly jump: Address,
  ) {}

  /** Gets a function ready to run its first instruction. For one that chooses, such as `strlen` in a static program, that is the first one of the chosen function. */
  static async start(open: OpenImage, start: Address, given: readonly FuzzArgument[], { settings = [], files: all = [{ open, name: "" }], ...system }: EmulationOptions = {}): Promise<Emulation | { problem: string }> {
    if (!["linux", "windows"].includes(open.image.platform.system!)) return { problem: "gander can only emulate programs for Linux and Windows" };
    const files = await placeFiles(all);
    const own = files.find((file) => file.open === open)!;
    const placeOfOwn = placesOf(files, own);
    const memory = placeMemory(given, placeOfOwn);
    const convention = conventionAt(open, start);
    const call = prepareCall(open.signatures.at(start), given, convention, (i) => {
      const argument = given[i]!;
      return argument.kind === "address" ? placeOfOwn(argument.at) : placeOf(i);
    });
    if ("problem" in call) return call;
    const channel = startEmulator();
    if ("problem" in channel) return channel;
    const target = await Target.connect(channel);
    const fail = (problem: string) => {
      target.close();
      return { problem };
    };
    const libc = await loadLibc(files[0]!.open.image);
    const { results = new Map() } = system;
    const imports = await loadProgram(files, target, libc, results.keys());
    if (!imports) return fail("the parts of the file cannot be in memory together");

    const { emulator } = target;
    const { threadStart } = files[0]!;
    await emulator.startHeap(HEAP);
    if (threadStart !== null) await emulator.setThreadStart(threadStart);
    await giveSystem(target, system);
    const replaced = await placeHooks(open, target, { start: own.chosen.get(start) ?? start, files, imports, libc, results });
    const emulation = new Emulation(target, own, files, memory, imports, call.sizes, replaced, address(LIBC + libc.functions.get(JUMP_NAME)!));
    if (convention.language !== "Go") emulation.failedConstructors = await runConstructors(open, emulation, start);

    for (const { at, bytes } of memory) {
      if (bytes.length === 0) continue;
      await emulator.map(at, BigInt(bytes.length), DATA);
      await target.write(at, bytes);
    }
    for (const setting of settings) {
      const bytes = setting.kind === "bytes" ? setting.bytes : integerBytes(placeOfOwn(setting.to));
      if (!(await target.write(placeOfOwn(setting.at), bytes))) return fail(`${bytes.length} bytes do not fit at ${hex(setting.at)}`);
    }
    await emulation.prepare(own.toProgram(own.chosen.get(start) ?? start), call.registers, call.stack, call.resultSize);
    if (convention.language === "Go") await addGoroutine(target);
    const ranges = files.flatMap((file) => file.writable);
    emulation.writable = await Promise.all(ranges.map(async ({ at, size }) => ({ at, bytes: (await target.read(at, Number(size)))! })));
    await emulator.begin();
    [emulation.steps, emulation.stop] = [0, { kind: "step" }];
    return emulation;
  }

  /** The next instruction is now the first one of a function, as after a call. `start`: in the memory of the program. `resultSize`: how many bytes of the stack it needs for its results. */
  async prepare(start: Address, registers: ReadonlyMap<string, Uint8Array>, stack: readonly bigint[] = [], resultSize = 0): Promise<void> {
    // The address to return to is 8 bytes before a multiple of 16.
    const entries = [RETURN, ...stack];
    const top = address(STACK_TOP - BigInt(Math.ceil(entries.length / 2) * 16 + Math.ceil(resultSize / 16) * 16) - 8n);
    await this.target.write(top, Buffer.concat(entries.map(integerBytes), Number(STACK + STACK_SIZE - top))); // the rest is zeros
    for (const [name, value] of [...EMPTY_REGISTERS, ...registers, ["rsp", integerBytes(top)], ["rip", integerBytes(start)]] as const) await this.target.setRegister(name, value);
  }

  /** The address in the file of the function. null: it is not in it. */
  toImage(at: bigint): Address | null {
    return this.own.toImage(at);
  }

  toProgram(at: Address): Address {
    return this.own.toProgram(at);
  }

  /** What an address is of, among the program and its libraries. */
  readonly fileAt = (at: bigint): { file: EmulatedFile; at: Address } | null => {
    for (const file of this.files) {
      const inFile = file.toImage(at);
      if (inFile !== null) return { file, at: inFile };
    }
    return null;
  };

  /** Runs until something stops it. */
  async run(seconds: number): Promise<void> {
    if (this.isInterrupted) {
      this.stop = { kind: "interrupted" };
      return;
    }
    const timer = setTimeout(() => this.interrupt(), Math.min(seconds * 1000, MAX_TIMER));
    try {
      await this.record(this.target.run());
    } finally {
      clearTimeout(timer);
    }
  }

  /** Stops the program, or the next run when it does not run yet. */
  interrupt(): void {
    this.isInterrupted = true;
    this.target.interrupt();
  }

  /** Runs one instruction. A call to a function of libc is one too. */
  async step(): Promise<void> {
    if (!(await this.runningCall())) await this.record(this.target.step());
    await this.finishCall();
  }

  /** Runs until the function of our libc returns, when one runs. */
  private async finishCall(): Promise<void> {
    const call = await this.runningCall();
    if (!call) return;
    const caller = this.toImage(await readInteger(this.target, address(call.stack)));
    if (caller === null) return this.run(Infinity); // the first function ended with a jump there
    await this.runTo(caller, call.stack + 1n);
    if (this.stop.kind === "breakpoint" && (await this.place()).at === caller) this.stop = { kind: "step" };
  }

  /** Runs one instruction, and all that it calls. */
  async stepOver(): Promise<void> {
    const { at, stack } = await this.place();
    const position = at === null ? null : this.own.open.code.positionOf(at);
    const instruction = position === null ? undefined : this.own.open.code.block(position)[0];
    if (instruction?.flow.kind !== "call") return this.step();
    await this.runTo(address(at! + BigInt(instruction.size)), stack);
  }

  /** Runs until the function returns to `caller`. */
  async stepOut(caller: Address): Promise<void> {
    await this.runTo(caller, (await this.place()).stack + 1n); // the same function can also return there from a call inside this one
  }

  /** Runs until an address of the file. `stack`: a call to the same function from inside has a lower one, and does not count. A `longjmp` to above it never gets to the address, so it stops where that goes. */
  async runTo(to: Address, stack = 0n): Promise<void> {
    const isNew = !this.breakpoints.has(to);
    if (isNew) await this.setBreakpoint(to, true);
    if (stack > 0n) await this.target.setBreakpoint(this.jump, true);
    for (;;) {
      await this.run(Infinity);
      if (this.stop.kind !== "breakpoint") break;
      const place = await this.place();
      if (place.next === this.jump) {
        if (place.stack < stack) continue;
        const goesOn = async () => this.stop.kind === "step" && isInLibc((await this.place()).next); // `sigsetjmp` still does something
        do await this.record(this.target.step()); while (await goesOn());
        break;
      }
      if (place.at !== to || place.stack >= stack) break;
    }
    if (stack > 0n) await this.target.setBreakpoint(this.jump, false);
    if (isNew) await this.setBreakpoint(to, false);
  }

  async setBreakpoint(at: Address, isOn: boolean): Promise<void> {
    if (isOn) this.breakpoints.add(at);
    else this.breakpoints.delete(at);
    await this.target.setBreakpoint(this.toProgram(at), isOn);
  }

  /** Goes back one instruction, or one call to a function of libc. */
  async stepBack(): Promise<void> {
    await this.record(this.target.stepBack());
    for (;;) {
      const call = await this.runningCall();
      if (call) await this.goBackTo(call.steps - 1);
      else if (isInLibc((await this.place()).next)) await this.record(this.target.stepBack()); // at the end of `longjmp`, the stack is not the one of its call
      else break;
    }
  }

  /** Goes back to where the function was after so many instructions. */
  async goBackTo(steps: number): Promise<void> {
    await this.record(this.target.goBackTo(steps));
  }

  /** Gives the result of the import or the system call that stopped the function. */
  async giveResult(result: bigint): Promise<void> {
    const registers = await this.target.registers();
    const [stack, at] = [registerValue(registers, "rsp"), registerValue(registers, "rip")];
    const after = this.stop.kind === "systemCall" ? { rip: at + SYSTEM_CALL_SIZE } : { rsp: stack + 8n, rip: await readInteger(this.target, address(stack)) };
    for (const [name, value] of Object.entries({ rax: result, ...after })) await this.target.setRegister(name, integerBytes(value));
    this.stop = { kind: "step" };
    await this.finishCall();
  }

  /** The function of our libc that the program called and that runs now, also when it called something else. null: the program runs its own code. */
  async runningCall(): Promise<LibcCall | null> {
    const registers = await this.target.registers();
    const [at, stack] = [registerValue(registers, "rip"), registerValue(registers, "rsp")];
    if (!isInLibc(at) && !(importIndex(address(at)) !== null && isInLibc(await readInteger(this.target, address(stack))))) return null;
    const call = await this.target.emulator.lastCall(stack);
    return call && { import: this.importAt(call.to)!, registers: this.target.registersIn(call.registers), stack: call.stack, steps: call.steps };
  }

  /** The registers for who looks at the code of the program: when a function of our libc runs, those that the program had when it called it. */
  async registers(): Promise<RegisterValues> {
    return (await this.runningCall())?.registers ?? this.target.registers();
  }

  /** `next`: the next instruction. `at`: the same, in the file. null: it is not in the image. */
  private async place(): Promise<{ next: bigint; at: Address | null; stack: bigint }> {
    const registers = await this.target.registers();
    const next = registerValue(registers, "rip");
    return { next, at: this.toImage(next), stack: registerValue(registers, "rsp") };
  }

  /** What does not run its own code at an address, as an import. */
  private importAt(at: Address): Import | undefined {
    const index = importIndex(at);
    return index === null ? this.replaced.get(at) : this.imports[index];
  }

  private async record(stopping: Promise<TargetStop>): Promise<void> {
    const { reason, steps } = await stopping;
    this.steps = steps!;
    this.stop = this.describe(reason);
    if (this.stop.kind === "returned" || this.stop.kind === "step" || this.stop.kind === "breakpoint") return;
    const by = (await this.runningCall())?.import ?? (await this.simulatedHere());
    this.stop = (await findUnknown(this, by)) ?? (by ? ({ ...this.stop, by: by.sourceName } as EmulationStop) : this.stop);
  }

  /** The function that the emulator does itself and that could not finish. */
  private async simulatedHere(): Promise<Import | undefined> {
    return this.stop.kind === "import" ? undefined : this.importAt(address(registerValue(await this.target.registers(), "rip")));
  }

  private describe(reason: StopReason): EmulationStop {
    if (reason.kind !== "badAccess") return reason;
    if (reason.how === "execute" && reason.address === RETURN) return { kind: "returned" };
    // What looks for the `catch` reads the code of each caller.
    if (reason.how === "read" && reason.address === RETURN) return { kind: "threw" };
    const found = importIndex(reason.address) === null ? undefined : this.importAt(reason.address);
    return found ? { kind: "import", import: found, how: reason.how === "execute" ? "call" : "data" } : reason;
  }
}

