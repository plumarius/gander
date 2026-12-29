/**
 * Puts the debug information of a DLL in an ELF file, which is where gander reads DWARF. `long` has 4 bytes on Windows,
 * so the compiler has to work for Windows, and it only writes PE files for it.
 */
import { zstdCompressSync } from "node:zlib";
import { restoreNames } from "./renamed.ts";

const PROGBITS = 1, STRTAB = 3, NOBITS = 8, COMPRESSED = 0x800;

export function toElf(dll: Buffer): Buffer {
  const pe = dll.readUInt32LE(0x3c);
  const base = dll.readBigUInt64LE(pe + 24 + 24);
  const longNames = dll.readUInt32LE(pe + 12) + dll.readUInt32LE(pe + 16) * 18;
  const first = pe + 24 + dll.readUInt16LE(pe + 20);
  const textUntil = (at: number) => dll.toString("latin1", at, dll.indexOf(0, at));
  const sections = Array.from({ length: dll.readUInt16LE(pe + 6) }, (_, i) => {
    const at = first + i * 40;
    const short = dll.toString("latin1", at, at + 8).replace(/\0.*$/, "");
    const [size, address, , start] = [8, 12, 16, 20].map((offset) => dll.readUInt32LE(at + offset)) as [number, number, number, number];
    return { name: short.startsWith("/") ? textUntil(longNames + Number(short.slice(1))) : short, size, address, bytes: dll.subarray(start, start + size) };
  });
  const text = sections.find(({ name }) => name === ".text")!;
  const debug = sections.filter(({ name }) => name.startsWith(".debug_"));

  const names = ["", ".text", ...debug.map(({ name }) => name), ".shstrtab"];
  const nameBytes = Buffer.from(`${names.join("\0")}\0`);
  const parts: Buffer[] = [];
  let end = 64 + 56;
  const headers: Buffer[] = [Buffer.alloc(64)];
  const add = (name: string, type: number, flags: number, address: bigint, bytes: Buffer, size = bytes.length) => {
    const header = Buffer.alloc(64);
    header.writeUInt32LE(name === "" ? 0 : nameBytes.indexOf(`\0${name}\0`) + 1, 0);
    header.writeUInt32LE(type, 4);
    [BigInt(flags), address, BigInt(end), BigInt(size)].forEach((value, i) => header.writeBigUInt64LE(value, 8 + i * 8));
    header.writeBigUInt64LE(1n, 48);
    headers.push(header);
    parts.push(bytes);
    end += bytes.length;
  };
  const start = base + BigInt(text.address);
  add(".text", NOBITS, 6, start, Buffer.alloc(0), text.size);
  for (const { name, bytes } of debug) {
    const header = Buffer.alloc(24);
    header.writeUInt32LE(2, 0);
    header.writeBigUInt64LE(BigInt(bytes.length), 8);
    header.writeBigUInt64LE(1n, 16);
    add(name, PROGBITS, COMPRESSED, 0n, Buffer.concat([header, zstdCompressSync(name === ".debug_str" ? restoreNames(bytes) : bytes, { params: { 100: 19 } })]));
  }
  add(".shstrtab", STRTAB, 0, 0n, nameBytes);

  const file = Buffer.alloc(64 + 56);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]).copy(file);
  file.writeUInt16LE(3, 16);
  file.writeUInt16LE(62, 18);
  file.writeUInt32LE(1, 20);
  file.writeBigUInt64LE(64n, 32);
  file.writeBigUInt64LE(BigInt(end), 40);
  [64, 56, 1, 64, headers.length, headers.length - 1].forEach((value, i) => file.writeUInt16LE(value, 52 + i * 2));
  // One part of the memory, for the code. The functions need an address, and nobody reads what they do.
  file.writeUInt32LE(1, 64);
  file.writeUInt32LE(5, 68);
  [0n, start, start, 0n, BigInt(text.size), 0x1000n].forEach((value, i) => file.writeBigUInt64LE(value, 72 + i * 8));
  return Buffer.concat([file, ...parts, ...headers]);
}
