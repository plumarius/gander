import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findInFile, type Image, loadImage } from "../../../src/loaders/index.ts";
import { type Address, address, hex } from "../../../src/shared/index.ts";
import type { Reading } from "./summary.ts";

const LLD = process.env.LLD ?? "/opt/homebrew/opt/lld/bin/ld.lld";
const STUB_SIZE = 8n;
/** More than what gander adds after the sections of the largest module. */
const ROOM = 0x1000000n;
/** The relocations to a slot. lld puts the slots in another place. */
const TO_SLOT = new Set([9, 19, 20, 22, 41, 42, 43]);

/** lld changes the instructions that find a thread variable into faster ones. */
const THREAD_SLOT = new Set([19, 20, 22]);
/** lld counts it from the end of the thread variables, because it also changed the call that gives their start. */
const FROM_THREAD_START = 21;
/** lld writes these again. */
const CHANGED = new Set([".note.gnu.property", ".note.gnu.build-id"]);

/** gander gives addresses to an object file in the way of a linker. lld does it here with the same addresses, and each section must have the same bytes. */
export async function compareLinked(path: string, { image, bytes }: Reading): Promise<string[]> {
  if (image.type !== "object") return [];
  const seen = new Set<string>();
  const sections = image.sections.filter(({ name, address: at }) => at !== null && !name.startsWith("("))
    .sort((a, b) => (a.address! < b.address! ? -1 : 1)).filter(({ name }) => !seen.has(name) && seen.add(name)); // a script cannot tell two with one name
  const end = sections.reduce((last, { address: at, size }) => (at! + size > last ? at! + size : last), 0n);
  const quote = (name: string) => (/^[\w.$]+$/.test(name) ? name : `"${name}"`);
  const script = [
    ...[...placesOfOthers(image, bytes)].map(([name, at]) => `"${name}" = ${hex(at)};`),
    "SECTIONS {", ...sections.map(({ name, address: at }) => `${quote(name)} ${hex(at!)} : { KEEP(*(${quote(name)})) }`),
    // Without a place, lld can put its own slots on top of a section of the file, and only sometimes the slots win.
    `.got ${hex(address(end + ROOM))} : { *(.got) }`, "}",
  ].join("\n");
  const folder = await mkdtemp(join(tmpdir(), "gander-lld-"));
  try {
    await Bun.write(join(folder, "script"), script);
    const options = "--unresolved-symbols=ignore-all --no-relax -O0 -z norelro -z notext --noinhibit-exec --no-check-sections -z nognustack -e 0 --build-id=none --image-base=0".split(" ");
    const child = Bun.spawn([LLD, "-o", join(folder, "out"), "-T", join(folder, "script"), ...options, path], { stdout: "ignore", stderr: "ignore" });
    await child.exited;
    const out = Bun.file(join(folder, "out"));
    const linked = await out.exists() ? loadImage(await out.bytes()) : null;
    if (linked?.kind !== "loaded") return ["lld cannot link it"];
    return compareBytes(image, bytes, linked.image, linked.bytes, sections.filter(({ name, offset }) => offset !== null && !CHANGED.has(name)).map(({ name }) => name));
  } finally {
    await rm(folder, { recursive: true });
  }
}

function compareBytes(ours: Image, ourBytes: Uint8Array, theirs: Image, theirBytes: Uint8Array, names: readonly string[]): string[] {
  const changed = new Map(ours.details.elf.relocations.map((relocation) => [relocation.address, relocation]));
  const threadCode = ours.details.elf.relocations.filter(({ type }) => THREAD_SLOT.has(type)).map((relocation) => relocation.address);
  const others = new Set(ours.imports.flatMap(({ slots }) => slots)); // gander keeps what the data has, and says apart that an import goes there
  const differences: string[] = [];
  for (const name of names) {
    const [mine, other] = [ours, theirs].map((image) => image.sections.find((section) => section.name === name));
    if (!other?.address || other.address !== mine!.address || other.offset === null) return [`lld does not have ${name} at ${hex(mine!.address!)}`];
    for (let i = 0n; i < mine!.size; i++) {
      const at = address(mine!.address! + i);
      const place = findInFile(ours.mappings, at);
      if (!place || ourBytes[Number(place.offset)] === theirBytes[Number(other.offset + i)]) continue;
      const covers = Array.from({ length: 8 }, (_, back) => address(at - BigInt(back)));
      if (threadCode.some((place) => at >= place - 4n && at < place + 12n)) continue;
      if (covers.some((start) => TO_SLOT.has(changed.get(start)?.type ?? 0) || changed.get(start)?.type === FROM_THREAD_START || others.has(start))) continue;
      differences.push(`${name}+${hex(i)}`);
    }
  }
  return differences.length === 0 ? [] : [`bytes that lld links in another way: ${differences.length}, such as ${differences[0]}`];
}

/** The addresses that gander gave to the symbols of other files. */
function placesOfOthers({ sections, symbols, imports, mappings }: Image, bytes: Uint8Array): Map<string, Address> {
  const places = new Map<string, Address>();
  const range = (name: string) => sections.find((section) => section.name === name);
  const [stubs, variables] = [range("(stubs)"), range("(variables of other files)")];
  const bySlot = new Map(imports.flatMap(({ name, slots }) => slots.map((slot) => [slot, name] as const)));
  for (let i = 0n; stubs && i < stubs.size; i += STUB_SIZE) {
    const at = address(stubs.address! + i);
    const { offset } = findInFile(mappings, at)!;
    const slot = address(at + 6n + BigInt(new DataView(bytes.buffer, bytes.byteOffset).getInt32(Number(offset) + 2, true)));
    places.set(bySlot.get(slot)!, at);
  }
  for (const { name, address: at } of symbols) if (variables && at >= variables.address! && at < variables.address! + variables.size) places.set(name, at);
  return places;
}
