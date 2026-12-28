import { CallFrames, type CoreDump, type DebugInfo, elfOf, type Image, readLoadedFile } from "../../../src/loaders/index.ts";
import { address } from "../../../src/shared/index.ts";

/** Going up the stack takes long, so only this many functions of each file are tried. */
const STACK_SAMPLES = 300;
const PAGE = 4096;

/** Everything that gander reads in a file, in parts. */
export function contentsOf(image: Image, info: DebugInfo | null, bytes: Uint8Array): Record<string, readonly unknown[]> {
  const elf = elfOf(image)!;
  const { platform, type, ownName, libraries, buildId, entry, fixedAddress, conventions, threadData, details: _, ...lists } = image;
  // The symbols of the relocations are those of `symbols`, `imports` and `otherSymbols` again.
  const { relocations, relocationSymbols: _again, otherSymbols, interpreter } = elf;
  return {
    header: [{ architecture: platform.processor, entry, fixedAddress, needed: libraries, type, interpreter, soname: ownName, buildId, loaded: readLoadedFile(bytes.subarray(0, PAGE)) }],
    ...lists,
    relocations, otherSymbols, conventions: [...conventions], threadData: threadData ? [threadData] : [],
    callFrames: callFrames(image, bytes),
    ...(info && { functions: info.functions, globals: info.globals, types: [...info.types.ids].map((id) => [id, info.types.get(id)]), lines: lines(info) }),
  };
}

/** Also the memory at the stack pointer of each thread, which has the number 7. */
export const coreContents = (core: CoreDump): Record<string, readonly unknown[]> => ({
  threads: core.threads.map((thread) => ({ ...thread, stack: core.read(thread.registers[7]!, 64), module: core.moduleAt(thread.registers[16]!)?.path })),
  modules: core.modules, regions: core.regions, signal: [core.signal],
});

/** The rules to go up the stack from the start and from the middle of some functions. */
function callFrames({ functionHints, codeExtents }: Image, bytes: Uint8Array): unknown[] {
  const starts = [...new Set([...codeExtents.flatMap(({ start, size }) => [start, start + size / 2n]), ...functionHints.map(({ address }) => address)])];
  const step = Math.max(1, Math.floor(starts.length / STACK_SAMPLES));
  const frames = CallFrames.read(bytes);
  return starts.filter((_, i) => i % step === 0).map((at) => [at, frames.frameAt(at)]);
}

/** The line of the first, the middle and the last byte of each function. */
const lines = ({ functions, lines }: DebugInfo) => functions.flatMap(({ ranges }) => ranges).flatMap(({ start, size }) => [start, start + size / 2n, start + size - 1n].map((at) => [at, lines.at(address(at))]));

/** One line for each thing, for a person or for `diff`. */
export function toLine(value: unknown): string {
  return JSON.stringify(value, (_, part) => {
    if (typeof part === "bigint") return `0x${BigInt.asUintN(64, part).toString(16)}`;
    if (part instanceof Map) return [...part];
    if (part instanceof Uint8Array) return part.toHex();
    return part;
  }) ?? "undefined";
}

/** A short text for each part that is another one when anything in the part changes. */
export function fingerprintsOf(contents: Record<string, readonly unknown[]>): Record<string, string> {
  return Object.fromEntries(Object.entries(contents).filter(([, part]) => part.length > 0).map(([name, part]) => {
    const hash = new Bun.CryptoHasher("sha256");
    for (const item of part) hash.update(`${toLine(item)}\n`);
    return [name, hash.digest("hex").slice(0, 10)];
  }));
}
