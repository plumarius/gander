import type { Target } from "../../debugger/index.ts";
import { elfOf, type Image, type Mapping, WRITES_ADDRESS } from "../../loaders/index.ts";
import { type Address, address } from "../../shared/index.ts";
import type { Memory } from "../memory.ts";
import { integerBytes } from "../run/integers.ts";
import type { EmulatedFile } from "./emulatedFile.ts";
import { FILES, GOROUTINE, GOROUTINE_SIZE, LIBC, STACK, STACK_SIZE, THREAD, THREAD_SIZE } from "./layout.ts";
import { Linker, type MissingImport } from "./linker.ts";
import { FILES_NAME, type OwnLibc, THREAD_NAME } from "./ownLibc.ts";
import { addWindowsThread } from "./windowsThread.ts";

const POINTER_SIZE = 8;
const PAGE = 0x1000n;
const DATA = { read: true, write: true, execute: false };

/**
 * Puts the files in the memory of the target, with a stack. `libc`: the one that they use. Gives what no file has, in the order of `importAddress`.
 * null: a file is damaged.
 */
export async function loadProgram(files: readonly EmulatedFile[], target: Target, libc: OwnLibc | null): Promise<readonly MissingImport[] | null> {
  const linker = new Linker(files);
  const images = new Map(files.map((file) => [file, new Placed(file.open, file.base)]));
  for (const [file, placed] of images) linkFile(file, placed, linker, libc);
  const library = libc && new Placed(libc, LIBC);
  if (libc && library) for (const each of libc.image.imports) for (const slot of each.slots) library.write(slot, linker.addMissing(each));
  for (const [file, placed] of images) {
    for (const { at, name, size } of file.open.image.copies) {
      const found = linker.find({ name, from: { kind: "any" } }, file);
      if (found) placed.writeBytes(at, images.get(found.file)!.read(address(found.at - found.file.base), Number(size)));
      const data = found ? undefined : libc?.data.get(name);
      if (!data) continue;
      placed.writeBytes(at, library!.read(data.address, Number(size < data.size ? size : data.size)));
      for (const pointer of libc!.image.pointers) if (pointer.to === data.address) library!.write(pointer.at, file.toProgram(at));
    }
  }

  const steps = [
    target.emulator.map(address(STACK), STACK_SIZE, DATA),
    target.emulator.map(address(THREAD), THREAD_SIZE, DATA), target.setRegister("fs_base", integerBytes(THREAD)),
  ];
  const ofLibc = libc?.data.get(THREAD_NAME);
  if (library && ofLibc) steps.push(target.write(address(THREAD), library.read(ofLibc.address, Number(ofLibc.size))));
  for (const offset of [0n, 16n]) steps.push(target.write(address(THREAD + offset), integerBytes(THREAD))); // code finds its thread at both places
  for (const [{ open: { image: { threadData } }, threadStart }, placed] of images) {
    if (!threadData || threadStart === null) continue;
    steps.push(target.emulator.map(threadStart, threadData.distance, DATA));
    // The first values can be pointers, which `placed` already has.
    if (threadData.initialized > 0n) steps.push(target.write(threadStart, placed.read(threadData.start, Number(threadData.initialized))));
  }
  if (library) {
    const list = listFiles(files);
    library.writeBytes(libc!.data.get(FILES_NAME)!.address, Buffer.concat([FILES, BigInt(list.count)].map(integerBytes)));
    steps.push(target.emulator.map(address(FILES), BigInt(list.bytes.length), DATA).then(() => target.write(address(FILES), list.bytes)));
  }
  if (files[0]!.open.image.platform.system === "windows") steps.push(addWindowsThread(target, images), target.emulator.setLinuxFrom(address(LIBC)).then(() => true));
  const loads = [...images.values(), ...(library ? [library] : [])].flatMap((placed) => placed.load(target));
  return (await Promise.all([...steps, ...loads])).every(Boolean) ? linker.missing : null;
}

/** The list of our libc: for each file, how far the system moved it, where its header is, and its name. */
function listFiles(files: readonly EmulatedFile[]): { count: number; bytes: Uint8Array } {
  const listed = files.flatMap((file) => {
    const { header } = file;
    return header !== null ? [{ file, start: file.toProgram(header) }] : []; // without its header, nobody can read it
  });
  const names = listed.map(({ file }) => new TextEncoder().encode(`${file.name}\0`));
  let at = FILES + BigInt(listed.length * 3 * POINTER_SIZE);
  const entries = listed.flatMap(({ file, start }, i) => {
    const entry = [file.base, start, at];
    at += BigInt(names[i]!.length);
    return entry;
  });
  return { count: listed.length, bytes: Uint8Array.from(Buffer.concat([...entries.map(integerBytes), ...names, new Uint8Array(1)])) };
}

/** Writes in a file the addresses that the system would write there. */
function linkFile(file: EmulatedFile, placed: Placed, linker: Linker, libc: OwnLibc | null): void {
  const { image } = file.open;
  const addends = new Map((elfOf(image)?.relocations ?? []).filter(({ type, addend }) => addend !== 0n && WRITES_ADDRESS.has(type)).map(({ address, addend }) => [address, addend]));
  for (const { slot, to } of linker.replaced(file)) placed.write(slot, to);
  for (const { slot, resolver } of image.choices) {
    const found = file.chosen.get(resolver);
    if (found !== undefined) placed.write(slot, file.toProgram(found));
  }
  for (const each of image.imports) {
    if (each.slots.length === 0) continue;
    const data = each.kind === "function" ? undefined : libc?.data.get(each.name);
    // The code asks if an optional import exists. When nobody has it, it does not. In a PE file, it is one that the program looks for at the first call.
    const isAsked = each.optional && image.details.format === "elf";
    const to = linker.find(each)?.at ?? (data ? data.address + LIBC : isAsked && !libc?.functions.has(each.name) ? 0n : linker.addMissing(each));
    for (const slot of each.slots) placed.write(slot, to + (addends.get(slot) ?? 0n));
  }
  for (const { slot, kind, offset, name } of image.threadSlots) {
    const found = name === null ? { file, at: file.threadStart ?? THREAD } : linker.findThreadVariable(name);
    if (!found) {
      const wanted = image.imports.find((each) => each.name === name);
      // The code adds the offset to the place of the image, and that is then the address of the import.
      if (wanted) placed.write(slot, kind === "offset" ? offset : linker.addMissing(wanted) + (kind === "distance" ? offset - THREAD : 0n));
      continue;
    }
    const start = found.file.threadStart ?? THREAD;
    placed.write(slot, kind === "image" ? start : found.at + offset - (kind === "offset" ? start : THREAD));
  }
}

/** The bytes of an image as the system has them after it loads the image, `base` after its own addresses. */
export class Placed {
  private readonly parts: { address: Address; bytes: Uint8Array }[];
  /** For places that the file has no bytes for. */
  private readonly late: { address: Address; bytes: Uint8Array }[] = [];

  private readonly image: Image;

  constructor({ image, memory }: { image: Image; memory: Memory }, private readonly base: bigint) {
    this.image = image;
    this.parts = image.mappings.map((mapping) => ({ address: mapping.address, bytes: Uint8Array.from(memory.read(mapping.address, Number(mapping.size))) }));
    for (const { at, to } of image.pointers) this.write(at, to + base);
  }

  write(at: Address, value: bigint): void {
    this.writeBytes(at, integerBytes(value));
  }

  writeBytes(at: Address, bytes: Uint8Array): void {
    const part = this.parts.find((part) => at >= part.address && at + BigInt(bytes.length) <= part.address + BigInt(part.bytes.length));
    if (part) part.bytes.set(bytes, Number(at - part.address));
    else this.late.push({ address: at, bytes });
  }

  /** Fewer bytes when the file does not have all. */
  read(at: Address, size: number): Uint8Array {
    const part = this.parts.find((part) => at >= part.address && at < part.address + BigInt(part.bytes.length));
    return part ? part.bytes.subarray(Number(at - part.address), Number(at - part.address) + size) : new Uint8Array();
  }

  load(target: Target): Promise<boolean>[] {
    const maps = this.image.mappings.map((mapping) => this.map(target, mapping));
    const writes = [...this.parts, ...this.late].filter(({ bytes }) => bytes.length > 0).map(({ address: at, bytes }) => target.write(address(at + this.base), bytes));
    return [...maps, ...writes];
  }

  /** The program can use whole pages, as in a real system. */
  private map(target: Target, { address: at, size, permissions }: Mapping): Promise<boolean> {
    const start = at - (at % PAGE);
    const end = at + size + PAGE - 1n;
    return target.emulator.map(address(start + this.base), end - (end % PAGE) - start, permissions);
  }
}

/** A function of Go has its goroutine in r14. After code with another convention, it takes it from the 8 bytes before the thread. */
export async function addGoroutine(target: Target): Promise<void> {
  await target.emulator.map(address(GOROUTINE), GOROUTINE_SIZE, DATA);
  await target.emulator.map(address(THREAD - GOROUTINE_SIZE), GOROUTINE_SIZE, DATA);
  await target.write(address(THREAD - BigInt(POINTER_SIZE)), integerBytes(GOROUTINE));
  await target.setRegister("r14", integerBytes(GOROUTINE));
}
