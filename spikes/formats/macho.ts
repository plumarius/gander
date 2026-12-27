// PROTOTYPE. Reads a thin Mach-O file (x86-64, or ARM64 without its code) into the `Image` of today.
// @ts-nocheck: it is for the engine of e5e5506, as the README says.
import type { Image } from "../../src/loaders/index.ts";
import type { Address } from "../../src/shared/index.ts";
import { at, lastBefore, type Loaded, type Misfits, NO_ELF, note, off, type StackRule, type Unwind } from "./common.ts";

interface Segment { name: string; address: bigint; size: bigint; offset: bigint; stored: bigint; writable: boolean; executable: boolean }
interface Section { name: string; segment: string; address: bigint; size: bigint; offset: number; flags: number; reserved1: number; reserved2: number }
interface Page { start: bigint; encoding: number; lsda: boolean }

const ARM64 = 0x0100000c;

export function loadMacho(bytes: Uint8Array): Loaded {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u8 = (o: number) => view.getUint8(o), u16 = (o: number) => view.getUint16(o, true), u32 = (o: number) => view.getUint32(o, true), u64 = (o: number) => view.getBigUint64(o, true);
  const text = (o: number, max = 4096) => { let end = o; while (end < bytes.length && end < o + max && bytes[end]) end++; return new TextDecoder().decode(bytes.subarray(o, end)); };
  if (u32(0) !== 0xfeedfacf) throw new Error("not a thin 64-bit Mach-O file");
  const misfits: Misfits = new Map();
  const isArm = u32(4) === ARM64;
  const segments: Segment[] = [], sections: Section[] = [], libraries: { name: string; kind: string }[] = [];
  const one: Record<string, number> = {};
  let uuid: string | null = null, main: bigint | null = null;
  for (let i = 0, o = 32; i < u32(16); i++, o += u32(o + 4)) {
    const command = u32(o);
    if (command === 0x19) {
      segments.push({ name: text(o + 8, 16), address: u64(o + 24), size: u64(o + 32), offset: u64(o + 40), stored: u64(o + 48), writable: (u32(o + 60) & 2) !== 0, executable: (u32(o + 60) & 4) !== 0 });
      for (let s = 0, e = o + 72; s < u32(o + 64); s++, e += 80) sections.push({ name: text(e, 16), segment: text(e + 16, 16), address: u64(e + 32), size: u64(e + 40), offset: u32(e + 48), flags: u32(e + 64), reserved1: u32(e + 68), reserved2: u32(e + 72) });
    } else if ([0xc, 0x80000018, 0x8000001f, 0x80000023].includes(command)) libraries.push({ name: text(o + u32(o + 8)), kind: ({ 0xc: "normal", 0x80000018: "weak", 0x8000001f: "re-export", 0x80000023: "upward" } as Record<number, string>)[command]! });
    else if (command === 0x1b) uuid = bytes.subarray(o + 8, o + 24).toHex();
    else if (command === 0x80000028) main = u64(o + 8);
    else one[command.toString(16)] = o;
  }
  const base = segments.find(({ name }) => name === "__TEXT")!.address;
  const place = (address: bigint) => { const s = segments.find((each) => address >= each.address && address < each.address + each.stored); return s ? Number(s.offset + address - s.address) : -1; };
  const inCode = (address: bigint) => sections.some((s) => address >= s.address && address < s.address + s.size && (s.flags & 0x80000000) !== 0);
  const cursor = (start: number) => { let o = start; return { get at() { return o; }, byte: () => u8(o++), text: () => { const t = text(o); o += new TextEncoder().encode(t).length + 1; return t; },
    uleb() { let v = 0n, s = 0n, b: number; do { b = BigInt(u8(o++)); v |= (b & 0x7fn) << s; s += 7n; } while (b & 0x80n); return v; },
    sleb() { let v = 0n, s = 0n, b: number; do { b = BigInt(u8(o++)); v |= (b & 0x7fn) << s; s += 7n; } while (b & 0x80n); return b & 0x40n ? v - (1n << s) : v; } }; };

  // Symbols
  const symbols: Image["symbols"][number][] = [];
  const names: { name: string; type: number; library: number; weak: boolean }[] = [];
  if (one["2"] !== undefined) {
    const o = one["2"], strings = u32(o + 16);
    for (let i = 0, e = u32(o + 8); i < u32(o + 12); i++, e += 16) {
      const type = u8(e + 4), described = u16(e + 6), value = u64(e + 8), name = text(strings + u32(e));
      names.push({ name, type, library: described >> 8, weak: (described & 0x40) !== 0 });
      if (type & 0xe0) { note(misfits, "symbol that says where the debug information is (stab)"); continue; }
      if ((type & 0xe) !== 0xe) continue;
      note(misfits, "symbol without a size and without a kind");
      symbols.push({ name, sourceName: name, address: at(value), size: 0n, kind: inCode(value) ? "function" : "data", binding: type & 1 ? "global" : "local", isHidden: (type & 0x10) !== 0, table: "static", version: null });
    }
  }

  // Imports: chained fixups, or the old opcodes.
  const imported = new Map<string, Image["imports"][number] & { slots: Address[] }>();
  const pointers: Image["pointers"][number][] = [];
  const gots = sections.filter(({ flags }) => [6, 7].includes(flags & 0xff));
  const isSlot = (address: bigint) => gots.some((s) => address >= s.address && address < s.address + s.size);
  const bind = (address: bigint, name: string, ordinal: number, weak: boolean, addend: bigint) => {
    if (ordinal === -2) note(misfits, "import from any library (flat lookup)");
    else if (ordinal === -3) note(misfits, "import whose definition another library can replace (weak lookup)");
    else if (ordinal <= 0) note(misfits, "import from the program itself, or from the one that loads it");
    else note(misfits, "import that names its library, and there is no version");
    if (addend) note(misfits, "import with a number to add to its address");
    if (!isSlot(address)) note(misfits, "address of an import in the data of the program");
    const library = libraries[ordinal - 1]?.name ?? null;
    const key = `${ordinal} ${name}`;
    let entry = imported.get(key);
    if (!entry) imported.set(key, entry = { name, sourceName: name, kind: "unknown", optional: weak, from: library ? { kind: "named", library, version: "" } : { kind: "any" }, slots: [] });
    entry.slots.push(at(address));
  };
  const formats = new Set<number>();
  if (one["80000034"] !== undefined) {
    const o = u32(one["80000034"] + 8), starts = o + u32(o + 4), importsAt = o + u32(o + 8), strings = o + u32(o + 12), kind = u32(o + 20);
    const importAt = (i: number) => {
      const wide = kind === 3 ? 16 : kind === 2 ? 8 : 4, e = importsAt + i * wide;
      if (kind === 3) { const v = u64(e); return { ordinal: Number(BigInt.asIntN(16, v & 0xffffn)), weak: ((v >> 16n) & 1n) === 1n, name: text(strings + Number(v >> 32n)), addend: BigInt.asIntN(64, u64(e + 8)) }; }
      const v = u32(e), low = v & 0xff;
      return { ordinal: low > 0xf0 ? low - 256 : low, weak: ((v >> 8) & 1) === 1, name: text(strings + (v >>> 9)), addend: kind === 2 ? BigInt(view.getInt32(e + 4, true)) : 0n };
    };
    for (let i = 0; i < u32(starts); i++) {
      const s = u32(starts + 4 + i * 4);
      if (!s) continue;
      const info = starts + s, pageSize = u16(info + 4), format = u16(info + 6), segment = u64(info + 8);
      formats.add(format);
      const stride = [1, 7, 9, 12].includes(format) ? 8 : 4;
      const isAuth = [1, 7, 9, 12].includes(format);
      for (let p = 0; p < u16(info + 20); p++) {
        let where = u16(info + 22 + p * 2);
        if (where === 0xffff) continue;
        for (;;) {
          const address = base + segment + BigInt(p * pageSize + where), value = u64(place(address));
          const next = isAuth ? Number((value >> 51n) & 0x7ffn) : Number((value >> 51n) & 0xfffn);
          const binds = isAuth ? ((value >> 62n) & 1n) === 1n : value >> 63n === 1n, signed = isAuth && value >> 63n === 1n;
          if (signed) note(misfits, "pointer that the system signs (arm64e)");
          if (binds) { const found = importAt(Number(value & (format === 12 || format === 9 ? 0xffffffn : isAuth ? 0xffffn : 0xffffffn))); bind(address, found.name, found.ordinal, found.weak, found.addend + (isAuth ? 0n : (value >> 24n) & 0xffn)); }
          else {
            const target = signed ? base + (value & 0xffffffffn) : isAuth ? (value & 0x7ffffffffffn) + (format === 1 ? 0n : base) : (value & 0xfffffffffn) + (format === 6 ? base : 0n);
            pointers.push({ at: at(address), to: at(target), slot: isSlot(address) });
          }
          if (next === 0) break;
          where += next * stride;
        }
      }
    }
    note(misfits, "pointer that is a link in a chain, so its bytes in the file are not its value", pointers.length);
  }
  const info = one["80000022"] ?? one["22"];
  if (info !== undefined) {
    const run = (start: number, size: number, lazy: boolean) => {
      const c = cursor(start); let ordinal = 0, name = "", weak = false, addend = 0n, address = 0n, segment = 0;
      const step = () => { bind(segments[segment]!.address + address, name, ordinal, weak, addend); address += 8n; };
      while (c.at < start + size) {
        const b = c.byte(), low = b & 15;
        switch (b >> 4) {
          case 0: if (!lazy) return; break;
          case 1: ordinal = low; break;
          case 2: ordinal = Number(c.uleb()); break;
          case 3: ordinal = low ? low - 16 : 0; break;
          case 4: name = c.text(); weak = (low & 1) === 1; break;
          case 5: break;
          case 6: addend = c.sleb(); break;
          case 7: segment = low; address = c.uleb(); break;
          case 8: address = BigInt.asUintN(64, address + c.uleb()); break;
          case 9: step(); break;
          case 10: step(); address = BigInt.asUintN(64, address + c.uleb()); break;
          case 11: step(); address += BigInt(low * 8); break;
          case 12: { const count = c.uleb(), skip = c.uleb(); for (let i = 0n; i < count; i++) { step(); address += skip; } break; }
        }
      }
    };
    run(u32(info + 16), u32(info + 20), false);
    run(u32(info + 32), u32(info + 36), true);
    const start = u32(info + 8), c = cursor(start); let segment = 0, address = 0n;
    const step = () => { const where = segments[segment]!.address + address; pointers.push({ at: at(where), to: at(u64(place(where))), slot: isSlot(where) }); address += 8n; };
    for (let going = true; going && c.at < start + u32(info + 12);) {
      const b = c.byte(), low = b & 15;
      switch (b >> 4) {
        case 0: going = false; break;
        case 2: segment = low; address = c.uleb(); break;
        case 3: address += c.uleb(); break;
        case 4: address += BigInt(low * 8); break;
        case 5: for (let i = 0; i < low; i++) step(); break;
        case 6: for (let i = c.uleb(); i > 0n; i--) step(); break;
        case 7: step(); address += c.uleb(); break;
        case 8: { const count = c.uleb(), skip = c.uleb(); for (let i = 0n; i < count; i++) { step(); address += skip; } break; }
      }
    }
  }

  // Functions
  const starts: bigint[] = [];
  if (one["26"] !== undefined) { const c = cursor(u32(one["26"] + 8)); let address = base; for (;;) { const step = c.uleb(); if (!step) break; address += step; starts.push(address); } }
  const holes: string[] = [];
  if (one["29"] !== undefined) for (let i = 0, o = u32(one["29"] + 8); i < u32(one["29"] + 12) / 8; i++, o += 8) holes.push(`${(base + BigInt(u32(o))).toString(16)} ${u16(o + 4)} bytes, kind ${u16(o + 6)}`);
  if (holes.length) note(misfits, "data inside the code that the file names (data in code)", holes.length);
  const reexports: string[] = [];
  const trie = one["80000033"] !== undefined ? u32(one["80000033"] + 8) : info !== undefined ? u32(info + 40) : 0;
  if (trie) {
    const walk = (o: number, name: string, depth: number) => {
      const c = cursor(trie + o), size = Number(c.uleb()), after = c.at + size;
      if (size) {
        const flags = c.uleb();
        if (flags & 8n) { const library = libraries[Number(c.uleb()) - 1]; reexports.push(`${name} -> ${library?.name} ${c.text()}`); note(misfits, "export that is in another library (forwarder)"); }
        else if (flags & 0x10n) note(misfits, "export that a function chooses (stub and resolver)");
      }
      const children = cursor(after), count = children.byte();
      for (let i = 0; i < count && depth < 300; i++) { const edge = children.text(); walk(Number(children.uleb()), name + edge, depth + 1); }
    };
    walk(0, "", 0);
  }

  // Compact unwind
  const pages: Page[] = [];
  const unwindSection = sections.find(({ name }) => name === "__unwind_info");
  let onlyDwarf = 0;
  if (unwindSection) {
    const o = unwindSection.offset, common = o + u32(o + 4), commonCount = u32(o + 8), index = o + u32(o + 20);
    for (let i = 0; i < u32(o + 24) - 1; i++) {
      const e = index + i * 12, first = u32(e), page = o + u32(e + 4);
      if (page === o) continue;
      const entries = page + u16(page + 4), count = u16(page + 6);
      for (let n = 0; n < count; n++) {
        let start: number, encoding: number;
        if (u32(page) === 2) { start = u32(entries + n * 8); encoding = u32(entries + n * 8 + 4); }
        else { const v = u32(entries + n * 4), which = v >>> 24; start = first + (v & 0xffffff); encoding = which < commonCount ? u32(common + which * 4) : u32(page + u16(page + 8) + (which - commonCount) * 4); }
        pages.push({ start: base + BigInt(start), encoding, lsda: (encoding & 0x40000000) !== 0 });
      }
    }
    pages.sort((a, b) => (a.start < b.start ? -1 : 1));
    onlyDwarf = pages.filter(({ encoding }) => ((encoding >>> 24) & 15) === (isArm ? 3 : 4)).length;
    note(misfits, "stack rule for a whole function, which is not true in its prologue", pages.length);
    if (onlyDwarf) note(misfits, "function whose rule says: look in __eh_frame", onlyDwarf);
  }
  const unwind: Unwind = {
    source: "__unwind_info", partOf: new Map(),
    startOf: (address) => { const page = lastBefore(pages, ({ start }) => start, address); return page ? at(page.start) : null; },
    rule(address): StackRule | null {
      const page = lastBefore(pages, ({ start }) => start, address);
      if (!page) return null;
      const { encoding } = page, mode = (encoding >>> 24) & 15;
      if (isArm) {
        if (mode === 2) return { register: 31, offset: BigInt(((encoding >>> 12) & 0xfff) * 16), isSure: false };
        return mode === 4 ? { register: 29, offset: 16n, isSure: false } : null;
      }
      if (mode === 1) return { register: 6, offset: 16n, isSure: false };
      if (mode === 2) return { register: 7, offset: BigInt(((encoding >>> 16) & 0xff) * 8), isSure: false };
      if (mode === 3) { // the size of the frame is in the instruction `sub rsp, N` of the function itself
        note(misfits, "stack rule whose number is inside an instruction");
        const size = u32(place(page.start + BigInt((encoding >>> 16) & 0xff)));
        return { register: 7, offset: BigInt(size + ((encoding >>> 13) & 7) * 8), isSure: false };
      }
      return null;
    },
  };
  if (libraries.some(({ kind }) => kind === "re-export")) note(misfits, "library that gives the exports of another one as its own");
  const entry = main === null ? null : base + main;
  if (entry !== null) note(misfits, "the entry of the file is `main` itself");
  const image: Image = {
    architecture: "x86-64", entry: entry === null ? null : at(entry), fixedAddress: (u32(24) & 0x200000) === 0 && u32(12) === 2,
    mappings: segments.filter(({ name, size }) => name !== "__PAGEZERO" && size > 0n).map((s) => ({ address: at(s.address), size: s.size, source: s.stored ? { offset: off(s.offset), size: s.stored } : null, permissions: { read: true, write: s.writable, execute: s.executable } })),
    sealed: segments.filter(({ name }) => name === "__DATA_CONST").map(({ address, size }) => ({ address: at(address), size })), variableSlots: [],
    sections: sections.map((s) => ({ name: s.name, address: at(s.address), size: s.size, offset: s.offset ? off(s.offset) : null, hasCode: (s.flags & 0x80000400) !== 0 })),
    symbols, imports: [...imported.values()], pointers, choices: [], conventions: new Map(), guardedCode: [], constructors: [], copies: [], threadData: null, threadSlots: [], coverage: [], diagnostics: [], debugSections: [],
    functionHints: [...(entry === null ? [] : [{ address: at(entry), origin: "entry" as const }]), ...starts.map((start) => ({ address: at(start), origin: "unwindTable" as const }))],
    codeExtents: starts.map((start, i) => { const s = sections.find((each) => start >= each.address && start < each.address + each.size)!; const end = starts[i + 1] ?? s.address + s.size; return { start: at(start), size: (end < s.address + s.size ? end : s.address + s.size) - start }; }),
    details: NO_ELF,
  };
  return { image, bytes, unwind, misfits, notes: { architecture: isArm ? "ARM64" : "x86-64", uuid, libraries, formats: [...formats], starts: starts.length, rules: pages.length, onlyDwarf, holes: holes.slice(0, 4), reexports: reexports.slice(0, 5), sizeOfImports: imported.size } };
}
