// PROTOTYPE. Reads a PE x86-64 file into the `Image` of today.
// @ts-nocheck: it is for the engine of e5e5506, as the README says.
import type { Image } from "../../src/loaders/index.ts";
import type { Address } from "../../src/shared/index.ts";
import { at, lastBefore, type Loaded, type Misfits, NO_ELF, note, off, type StackRule, type Unwind } from "./common.ts";

interface Section { name: string; rva: number; size: number; offset: number; stored: number; flags: number }
interface Code { at: number; op: number; info: number; more: number }
interface Record { begin: number; end: number; prolog: number; flags: number; version: number; frame: number; frameOffset: number; codes: Code[]; parent: [number, number, number] | null; handler: number | null }

/** From the numbers of the processor, which .xdata has, to those of DWARF. */
const DWARF = [0, 2, 1, 3, 7, 6, 4, 5, 8, 9, 10, 11, 12, 13, 14, 15];

export function loadPe(bytes: Uint8Array): Loaded {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u8 = (o: number) => view.getUint8(o), u16 = (o: number) => view.getUint16(o, true), u32 = (o: number) => view.getUint32(o, true), u64 = (o: number) => view.getBigUint64(o, true);
  const misfits: Misfits = new Map();
  const pe = u32(0x3c), optional = pe + 24;
  if (u16(pe + 4) !== 0x8664 || u16(optional) !== 0x20b) throw new Error("not x86-64");
  const base = u64(optional + 24), entry = u32(optional + 16), headers = u32(optional + 60), characteristics = u16(optional + 70), subsystem = u16(optional + 68);
  const directory = (i: number) => (i < u32(optional + 108) ? { rva: u32(optional + 112 + i * 8), size: u32(optional + 116 + i * 8) } : { rva: 0, size: 0 });
  const sections: Section[] = Array.from({ length: u16(pe + 6) }, (_, i) => {
    const o = optional + u16(pe + 20) + i * 40;
    return { name: text(o, 8), size: u32(o + 8), rva: u32(o + 12), stored: u32(o + 16), offset: u32(o + 20), flags: u32(o + 36) };
  });
  function text(o: number, max = 4096) { let end = o; while (end < bytes.length && end < o + max && bytes[end]) end++; return new TextDecoder().decode(bytes.subarray(o, end)); }
  const place = (rva: number): number => {
    if (rva < headers) return rva;
    const found = sections.find((s) => rva >= s.rva && rva < s.rva + Math.min(s.stored, s.size || s.stored));
    return found ? found.offset + rva - found.rva : -1;
  };
  const va = (rva: number) => at(base + BigInt(rva));

  const imports: Image["imports"][number][] = [];
  const byOrdinal: string[] = [];
  const takeImport = (library: string, name: string | null, ordinal: number, slot: number, delayed: boolean) => {
    if (name === null) { note(misfits, "import without a name, only an ordinal"); byOrdinal.push(`${library}#${ordinal}`); }
    note(misfits, "import that names its library, and there is no version");
    if (delayed) note(misfits, "import that the program resolves at the first call (delay)");
    const shown = name ?? `${library}#${ordinal}`;
    imports.push({ name: shown, sourceName: shown, kind: "unknown", optional: delayed, from: { kind: "named", library, version: "" }, slots: [va(slot)] });
  };
  const readThunks = (library: string, names: number, slots: number, delayed: boolean) => {
    for (let i = 0; ; i++) {
      const value = u64(place(names + i * 8));
      if (value === 0n) return;
      if (value >> 63n) takeImport(library, null, Number(value & 0xffffn), slots + i * 8, delayed);
      else takeImport(library, text(place(Number(value)) + 2), 0, slots + i * 8, delayed);
    }
  };
  if (directory(1).rva) for (let o = place(directory(1).rva); u32(o + 12); o += 20) readThunks(text(place(u32(o + 12))), u32(o) || u32(o + 16), u32(o + 16), false);
  if (directory(13).rva) for (let o = place(directory(13).rva); u32(o + 4); o += 32) readThunks(text(place(u32(o + 4))), u32(o + 16), u32(o + 12), true);

  const symbols: Image["symbols"][number][] = [];
  const forwarders: string[] = [];
  const exported = directory(0);
  if (exported.rva) {
    const o = place(exported.rva), first = u32(o + 16), count = u32(o + 20), functions = place(u32(o + 28));
    const names = new Map<number, string[]>();
    for (let i = 0; i < u32(o + 24); i++) { const which = u16(place(u32(o + 36)) + i * 2); names.set(which, [...(names.get(which) ?? []), text(place(u32(place(u32(o + 32)) + i * 4)))]); }
    for (let i = 0; i < count; i++) {
      const rva = u32(functions + i * 4);
      if (!rva) continue;
      const named = names.get(i) ?? [];
      if (named.length === 0) note(misfits, "export without a name, only an ordinal");
      if (rva >= exported.rva && rva < exported.rva + exported.size) { note(misfits, "export that is in another library (forwarder)"); forwarders.push(`${named[0] ?? `#${first + i}`} -> ${text(place(rva))}`); continue; }
      const section = sections.find((s) => rva >= s.rva && rva < s.rva + s.size);
      const kind = section && section.flags & 0x20000000 ? "function" : "data";
      for (const name of named.length ? named : [`#${first + i}`]) symbols.push({ name, sourceName: name, address: va(rva), size: 0n, kind, binding: "global", isHidden: false, table: "dynamic", version: null });
    }
  }

  const pointers: Image["pointers"][number][] = [];
  const relocs = directory(5);
  if (relocs.rva) for (let o = place(relocs.rva), end = o + relocs.size; o < end && u32(o + 4); o += u32(o + 4)) {
    for (let e = o + 8; e < o + u32(o + 4); e += 2) {
      const type = u16(e) >> 12, rva = u32(o) + (u16(e) & 0xfff);
      if (type === 10) pointers.push({ at: va(rva), to: at(u64(place(rva))), slot: false });
      else if (type !== 0) note(misfits, `relocation of type ${type}`);
    }
  }

  // Load config: the functions whose address the program takes, and the pointers that a checked call goes through.
  const config = directory(10).rva ? place(directory(10).rva) : 0;
  const field = (o: number, wide = true) => (config && u32(config) >= o + 8 ? (wide ? u64(config + o) : BigInt(u32(config + o))) : 0n);
  const taken: Address[] = [];
  const guardFlags = Number(field(144, false)), extra = guardFlags >>> 28, table = field(128);
  if (table) for (let i = 0; i < Number(field(136)); i++) taken.push(va(u32(place(Number(table - base)) + i * (4 + extra))));
  if (taken.length) note(misfits, "function hint from the table of checked calls (CFG)", taken.length);
  const guards = [field(112), field(120)].filter((each) => each).map((each) => at(each));
  if (guards.length) note(misfits, "slot that calls the function in rax (guard dispatch)", 1);

  const records: Record[] = [];
  const readUnwind = (begin: number, end: number, info: number): Record => {
    const o = place(info), count = u8(o + 2), codes: Code[] = [];
    const version = u8(o) & 7, flags = u8(o) >> 3;
    for (let i = 0; i < count;) {
      const c = o + 4 + i * 2, op = u8(c + 1) & 15, detail = u8(c + 1) >> 4;
      const slots = op === 1 ? (detail ? 3 : 2) : op === 4 || op === 8 ? 2 : op === 5 || op === 9 ? 3 : 1;
      codes.push({ at: u8(c), op, info: detail, more: op === 1 ? (detail ? u32(c + 2) : u16(c + 2) * 8) : 0 });
      i += slots;
    }
    const after = o + 4 + ((count + 1) & ~1) * 2;
    if (version !== 1) note(misfits, `unwind records of version ${version}`);
    return { begin, end, prolog: u8(o + 1), flags, version, frame: u8(o + 3) & 15, frameOffset: (u8(o + 3) >> 4) * 16, codes, parent: flags & 4 ? [u32(after), u32(after + 4), u32(after + 8)] : null, handler: flags & 3 ? u32(after) : null };
  };
  const exceptions = directory(3);
  if (exceptions.rva) for (let o = place(exceptions.rva), end = o + exceptions.size; o < end; o += 12) if (u32(o)) records.push(readUnwind(u32(o), u32(o + 4), u32(o + 8)));
  records.sort((a, b) => a.begin - b.begin);

  const partOf = new Map<Address, Address>();
  for (const { begin, parent } of records) {
    let root = parent;
    for (let i = 0; root && i < 32; i++) { const above = readUnwind(...root).parent; if (!above) break; root = above; }
    if (root) partOf.set(va(begin), va(root[0]));
  }
  if (partOf.size) note(misfits, "part of a function that the file names (chained unwind)", partOf.size);
  const handlers = records.filter(({ handler }) => handler !== null).length;
  if (handlers) note(misfits, "function with a handler of exceptions, whose data has the format of its language", handlers);

  const recordAt = (address: bigint) => { const rva = Number(address - base); const r = lastBefore(records, (each) => BigInt(each.begin), BigInt(rva)); return r && rva < r.end ? { r, inside: rva - r.begin } : null; };
  const unwind: Unwind = {
    source: ".pdata", partOf,
    startOf: (address) => { const found = recordAt(address); return found ? va(found.r.begin) : null; },
    rule(address): StackRule | null {
      const found = recordAt(address);
      if (!found) return null;
      let height = 8, frame: { register: number; offset: number } | null = null;
      const all: Record[] = [found.r];
      for (let r = found.r; r.parent && all.length < 32;) all.push(r = readUnwind(...r.parent));
      for (const [level, r] of all.reverse().entries()) {
        const isOwn = level === all.length - 1;
        for (const { at: when, op, info, more } of [...r.codes].reverse()) {
          if (isOwn && when > found.inside) continue;
          if (op === 0) height += 8;
          else if (op === 1) height += more;
          else if (op === 2) height += info * 8 + 8;
          else if (op === 3) frame = { register: DWARF[r.frame]!, offset: height - r.frameOffset };
          else if (op === 10) height += info ? 48 : 40;
        }
      }
      return frame ? { ...{ register: frame.register, offset: BigInt(frame.offset) }, isSure: false } : { register: 7, offset: BigInt(height), isSure: false };
    },
  };

  const tls = directory(9);
  const constructors: Address[] = [];
  if (tls.rva) {
    note(misfits, "thread variables: the program finds them with an index and gs:[0x58], not with a distance");
    const callbacks = u64(place(tls.rva) + 24);
    if (callbacks) for (let o = place(Number(callbacks - base)); u64(o); o += 8) constructors.push(at(u64(o)));
  }
  let debugFile: unknown = null;
  if (directory(6).rva) for (let i = 0, o = place(directory(6).rva); i < directory(6).size / 28; i++, o += 28) {
    const where = u32(o + 24);
    if (u32(o + 12) === 2 && u32(where) === 0x53445352) debugFile = { guid: bytes.subarray(where + 4, where + 20).toHex(), age: u32(where + 20), path: text(where + 24) };
  }
  if (debugFile) note(misfits, "debug information in another file, known by GUID and age");
  const strings = u32(pe + 12) + u32(pe + 16) * 18;
  const image: Image = {
    architecture: "x86-64", entry: entry ? va(entry) : null, fixedAddress: (characteristics & 0x40) === 0,
    mappings: [{ address: at(base), size: BigInt(headers), source: { offset: off(0), size: BigInt(headers) }, permissions: { read: true, write: false, execute: false } },
      ...sections.map((s) => ({ address: va(s.rva), size: BigInt(s.size), source: s.stored ? { offset: off(s.offset), size: BigInt(Math.min(s.stored, s.size)) } : null, permissions: { read: (s.flags & 0x40000000) !== 0, write: (s.flags & 0x80000000) !== 0, execute: (s.flags & 0x20000000) !== 0 } }))],
    sealed: [], variableSlots: [], symbols, imports, pointers, choices: [], conventions: new Map(), guardedCode: [], constructors, copies: [], threadData: null, threadSlots: [], coverage: [], diagnostics: [],
    sections: sections.map((s) => ({ name: s.name[0] === "/" ? text(strings + Number(s.name.slice(1))) : s.name, size: BigInt(s.size), address: va(s.rva), offset: s.stored ? off(s.offset) : null, hasCode: (s.flags & 0x20) !== 0 })),
    functionHints: [...(entry ? [{ address: va(entry), origin: "entry" as const }] : []), ...symbols.filter(({ kind }) => kind === "function").map(({ address }) => ({ address, origin: "symbol" as const })),
      ...taken.map((address) => ({ address, origin: "symbol" as const })), ...constructors.map((address) => ({ address, origin: "initializer" as const })), ...records.map(({ begin }) => ({ address: va(begin), origin: "unwindTable" as const }))],
    codeExtents: records.map(({ begin, end }) => ({ start: va(begin), size: BigInt(end - begin) })),
    debugSections: [], details: NO_ELF,
  };
  return { image, bytes, unwind, misfits, notes: { base, subsystem, debugFile, byOrdinal: byOrdinal.slice(0, 5), forwarders: forwarders.slice(0, 5), guards, records: records.length, taken: taken.length } };
}
