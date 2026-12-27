import { basename } from "node:path";
import type { Frame, Module } from "../../loaders/index.ts";
import { type Address, address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";

const PAGE = 0x1000n;

/** Finds the address in the image of each frame of one log. */
export class FrameFinder {
  /** How far from its own addresses the image was in memory. A log can have several processes. */
  private readonly bases: ReadonlySet<bigint>;

  constructor(private readonly open: OpenImage, private readonly fileName: string, frames: readonly Frame[]) {
    const basesFrom = (place: (frame: Frame) => Address | null) => new Set(frames.flatMap((frame) => {
      const at = frame.pc === null ? null : place(frame);
      return at === null ? [] : [frame.pc! - at];
    }));
    const bases = open.image.fixedAddress ? new Set([0n]) : basesFrom((frame) => this.fromModule(frame));
    this.bases = bases.size > 0 ? bases : basesFrom((frame) => this.fromPage(frame));
  }

  /** null: it is in another file, or the log has no address for it. */
  find(frame: Frame): Address | null {
    if (frame.module && !this.isThis(frame.module)) return null;
    return this.fromModule(frame) ?? this.fromBase(frame);
  }

  private isThis({ path, buildId }: Module): boolean {
    const own = this.open.image;
    // The log has the name that the program asks for, and the file can have a longer one, such as libasan.so.8.0.0.
    if (buildId !== null && own.buildId !== null) return buildId === own.buildId;
    // The kernel writes crc_ccitt for crc-ccitt.ko.
    return [this.fileName, own.ownName, this.fileName.replaceAll("-", "_")].includes(basename(path));
  }

  private fromModule({ module, name, nameOffset }: Frame): Address | null {
    if (!module || !this.isThis(module)) return null;
    if (nameOffset !== null) return this.functionsOf(name!).map((start) => this.codeAt(start + nameOffset)).find((at) => at !== null) ?? null;
    if (!module.offset) return null;
    const { from, value } = module.offset;
    const { mappings } = this.open.image;
    if (from === "memory") return this.codeAt(value) ?? this.codeAt(value + mappings[0]!.address);
    for (const { address: start, source, permissions } of mappings) {
      if (!source || !permissions.execute) continue;
      // The system maps whole pages, so the part in memory starts before the one of the file.
      const at = this.codeAt(start + value - (from === "disk" ? source.offset : source.offset % PAGE));
      if (at !== null) return at;
    }
    return null;
  }

  private fromBase({ pc }: Frame): Address | null {
    if (pc === null) return null;
    for (const base of this.bases) {
      const at = this.codeAt(pc - base);
      if (at !== null) return at;
    }
    return null;
  }

  /** An image moves by whole pages, so the place in the page says which part of the function it is. null: there are several. */
  private fromPage({ name, pc }: Frame): Address | null {
    const { functions } = this.open;
    const places = (name === null ? [] : this.functionsOf(name)).flatMap((start) => {
      const entry = functions.at(start)!;
      return (entry.kind === "code" ? entry.ranges : []).flatMap(({ address: first, size }) => {
        const inRange = first + ((((pc! - first) % PAGE) + PAGE) % PAGE);
        const all = Array.from({ length: Math.ceil(size / Number(PAGE)) }, (_, i) => address(inRange + BigInt(i) * PAGE));
        return all.filter((at) => at < first + BigInt(size)).map((at) => ({ at, isNamed: functions.partOf(at) === start }));
      });
    });
    // Most logs have the name of the part. With debug information, gdb writes the name of the function.
    const named = places.filter(({ isNamed }) => isNamed);
    const [found, ...others] = named.length > 0 ? named : places;
    return found && others.length === 0 ? found.at : null;
  }

  /** For a frame without an address: the first instruction of its line of the source, inside the function. */
  findByLine({ module, name, source }: Frame): Address | null {
    if (module && !this.isThis(module)) return null;
    const [start, ...others] = name === null ? [] : this.functionsOf(name);
    if (start === undefined || others.length > 0) return null;
    const entry = this.open.functions.at(start)!;
    if (!source || entry.kind !== "code") return null;
    for (const { address: first, size } of entry.ranges) {
      for (let at = first; at < first + BigInt(size); at = address(at + 1n)) {
        const line = this.open.debug.lines.at(at);
        if (line?.line === source.line && basename(line.file) === basename(source.file)) return at;
      }
    }
    return null;
  }

  /** The starts of the functions, or of their parts, because the kernel also writes `parse.cold+0x5`. ASan and gdb write the parameters of C++ after the name. */
  private functionsOf(name: string): Address[] {
    const { names, functions } = this.open;
    const found = [name, name.replace(/\(.*\)( const)?$/, "")].map((text) => names.find(text).filter((at) => functions.partOf(at) === at));
    return found.find((addresses) => addresses.length > 0) ?? [];
  }

  /** A function can end with a call that does not return, and then the address of the frame is the one after the function. */
  private codeAt(at: bigint): Address | null {
    const { functions } = this.open;
    return at > 0n && (functions.startOf(address(at)) ?? functions.startOf(address(at - 1n))) !== null ? address(at) : null;
  }
}
