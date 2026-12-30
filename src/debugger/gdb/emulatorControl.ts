import { type Address, address } from "../../shared/index.ts";
import type { HeapBlock } from "../stop.ts";
import type { Connection } from "./connection.ts";
import type { Region } from "./regions.ts";

/** What the program can do with a range of memory. */
interface Access { read: boolean; write: boolean; execute: boolean }

/** What happens when the program gets to the first instruction of a function. */
export interface Hook {
  /** The emulator does what the function of libc with this name does, if it knows it. */
  name?: string;
  /** The function only gives this back. */
  result?: bigint;
  /** The function to run when the emulator does not know the name. */
  otherwise?: Address;
  /** The program has code at the address, which does not run. */
  isInside?: boolean;
}

/** A call to a function that ran in the place of another one. `registers`: the bytes of all of them at the call. */
export interface HookedCall { to: Address; steps: number; stack: bigint; registers: Uint8Array }

/** A number as the packets have it. */
const digits = (value: bigint) => value.toString(16);
const hexOf = (path: string) => Buffer.from(path).toString("hex");

/** Where the program gets the input: in its memory, with a zero after the bytes when it is a text, or in a file with this path. */
export type InputPlace = { kind: "bytes" | "text"; at: Address } | { kind: "file"; path: string };

/** What a fuzzer does. All addresses are those that the program sees. */
export interface FuzzSetup {
  /** Where the bytes go that change, and how many there can be. */
  input: InputPlace;
  longest: number;
  /** The registers and the memory that get how many there are. */
  sizes: readonly (string | Address)[];
  /** Where the program and its libraries are. The fuzzer looks for new code in all of them. */
  files: readonly { start: Address; size: bigint }[];
  /** The function ends when it goes there. */
  end: Address;
  /** Two runs with the same number do the same. */
  random: number;
}

/** What a fuzzer did until now. `inputs`: those that run code that others do not. */
export interface FuzzCounts { runs: number; inputs: number; places: number }

/** Inputs that stop the program at the same place in the same way. `at`: the instruction, or the one after a call to other code. 0: they do not end. */
export interface FuzzPlace { reason: string; at: Address; count: number; shortest: Uint8Array }

const PAGE = 0x1000n;
const pageOf = (at: bigint) => address(at - (at % PAGE));

/** What only the emulator of gander can do. */
export class EmulatorControl {
  private readonly mapped: Region[] = [];
  private heapStart: Address | null = null;

  constructor(private readonly connection: Connection, private readonly numberOf: (register: string) => number) {}

  /** Adds memory with zeros. The program can use exactly these bytes, but the rest of their pages is not free. false: there is something at the address already. */
  async map(at: Address, size: bigint, { read, write, execute }: Access): Promise<boolean> {
    const isDone = await this.change("map", `${digits(at)},${digits(size)},${read ? "r" : ""}${write ? "w" : ""}${execute ? "x" : ""}`);
    if (isDone) this.mapped.push({ start: pageOf(at), end: pageOf(at + size + PAGE - 1n), isCode: execute, name: "" });
    return isDone;
  }

  /** Says where `malloc` gives memory. */
  async startHeap(at: Address): Promise<void> {
    if (await this.change("heap", digits(at))) this.heapStart = at;
  }

  /** false: the emulator does not know what to do there. */
  addHook(at: Address, { name, result, otherwise, isInside }: Hook): Promise<boolean> {
    const parts = [digits(at)];
    if (isInside) parts.push("inside");
    if (name !== undefined && /^\w+$/.test(name)) parts.push(`name:${name}`);
    if (result !== undefined) parts.push(`result:${digits(BigInt.asUintN(64, result))}`);
    if (otherwise !== undefined) parts.push(`otherwise:${digits(otherwise)}`);
    return this.change("hook", parts.join(";"));
  }

  /** What a system call gives back, by its number. */
  async setResult(call: number, result: bigint): Promise<void> {
    await this.change("result", `${call.toString(16)},${digits(BigInt.asUintN(64, result))}`);
  }

  /** Only the code from this address on makes system calls of Linux. The others stop the program. */
  async setLinuxFrom(at: Address): Promise<void> {
    await this.change("linux", digits(at));
  }

  /** What the program reads from its standard input. */
  async setInput(bytes: Uint8Array): Promise<void> {
    await this.change("input", bytes.toHex());
  }

  /** Gives the program a file, which it finds when it opens this path. */
  async setFile(path: string, bytes: Uint8Array): Promise<void> {
    await this.change("file", `${hexOf(path)},${bytes.toHex()}`);
  }

  /** Says where the variables of the thread start. */
  async setThreadStart(at: Address): Promise<void> {
    await this.change("thread", digits(at));
  }

  /** The program is at its start now, so nobody can go back to what it did before. */
  async begin(): Promise<void> {
    await this.change("begin");
  }

  /** The program is only for a fuzzer after this. */
  async startFuzzer({ input, longest, sizes, files, end, random }: FuzzSetup): Promise<boolean> {
    const places = sizes.map((place) => (typeof place === "string" ? `register:${this.numberOf(place).toString(16)}` : `memory:${digits(place)}`));
    const parts = [`${input.kind}:${input.kind === "file" ? hexOf(input.path) : digits(input.at)}`, `longest:${longest.toString(16)}`, ...files.map(({ start, size }) => `code:${digits(start)},${digits(size)}`), `end:${digits(end)}`, `random:${random.toString(16)}`, ...places];
    return this.change("fuzz", parts.join(";"));
  }

  /** Gives the fuzzer an input to start from. */
  async addSeed(bytes: Uint8Array): Promise<void> {
    await this.change("seed", bytes.toHex());
  }

  /** Runs the program with other inputs for some time. */
  async fuzz(milliseconds: number): Promise<FuzzCounts> {
    const [runs, inputs, places] = (await this.connection.ask(`QGander.run:${milliseconds.toString(16)}`)).split(",").map((text) => parseInt(text, 16));
    return { runs: runs!, inputs: inputs!, places: places! };
  }

  /** One of `FuzzCounts.inputs`. */
  async fuzzInput(index: number): Promise<Uint8Array> {
    return Uint8Array.fromHex(await this.connection.ask(`qGander.entry:${index.toString(16)}`));
  }

  async fuzzPlace(index: number): Promise<FuzzPlace> {
    const [reason, at, count, shortest] = (await this.connection.ask(`qGander.place:${index.toString(16)}`)).split(",");
    return { reason: reason!, at: address(BigInt(`0x${at}`)), count: parseInt(count!, 16), shortest: Uint8Array.fromHex(shortest!) };
  }

  /** The code that some input ran. */
  async reached(): Promise<{ start: Address; end: Address }[]> {
    const ranges = (await this.connection.ask("qGander.reached")).split(";").slice(0, -1);
    return ranges.map((range) => range.split(",").map((text) => address(BigInt(`0x${text}`)))).map(([start, end]) => ({ start: start!, end: end! }));
  }

  /** What the program wrote for the user to read. */
  async output(): Promise<Uint8Array> {
    return Uint8Array.fromHex(await this.connection.ask("qGander.output"));
  }

  /** The files that the program wrote and did not remove. `path`: as the program or the user wrote it. */
  async writtenFiles(): Promise<{ path: string; size: number }[]> {
    const files = (await this.connection.ask("qGander.written")).split(";").slice(0, -1).map((file) => file.split(","));
    return files.map(([path, size]) => ({ path: Buffer.from(path!, "hex").toString(), size: parseInt(size!, 16) }));
  }

  /** What a file of the program has. null: it is not there. */
  async readFile(path: string): Promise<Uint8Array | null> {
    const [size, bytes] = (await this.connection.ask(`qGander.file:${hexOf(path)}`)).split(",");
    return size === "" ? null : Uint8Array.fromHex(bytes!);
  }

  /** The path that the system call which stopped the program is about, when nobody said if there is such a file. */
  async unknownPath(): Promise<string | null> {
    return Buffer.from(await this.connection.ask("qGander.unknownPath"), "hex").toString() || null;
  }

  /** The memory of `malloc` that has an address, or the nearest one. null: the address is not of `malloc`. */
  async blockAt(at: Address): Promise<HeapBlock | null> {
    const [start, size, isFree] = (await this.connection.ask(`qGander.block:${digits(at)}`)).split(",");
    return size === undefined ? null : { at: address(BigInt(`0x${start}`)), size: BigInt(`0x${size}`), isFree: isFree === "1" };
  }

  /** The last call that a hook sent to another function and that did not return, for a top of the stack. */
  async lastCall(top: bigint): Promise<HookedCall | null> {
    const [to, steps, stack, registers] = (await this.connection.ask(`qGander.call:${digits(top)}`)).split(",");
    return registers === undefined ? null : { to: address(BigInt(`0x${to}`)), steps: parseInt(steps!, 16), stack: BigInt(`0x${stack}`), registers: Uint8Array.fromHex(registers) };
  }

  /** The memory that the program has. */
  async regions(): Promise<Region[]> {
    const end = pageOf(BigInt(`0x${await this.connection.ask("qGander.heapEnd")}`) + PAGE - 1n);
    return this.heapStart === null || end <= this.heapStart ? this.mapped : [...this.mapped, { start: this.heapStart, end, isCode: false, name: "" }];
  }

  private async change(what: string, value = ""): Promise<boolean> {
    return (await this.connection.ask(`QGander.${what}:${value}`)) === "OK";
  }
}
