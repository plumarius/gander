import { expect, test } from "bun:test";
import { join } from "node:path";
import { loadImage } from "../../loadImage.ts";
import { CoreDump } from "./coreDump.ts";

const open = async (name: string) => Bun.gunzipSync(await Bun.file(join(import.meta.dir, "../../../../tests/fixtures/core", `${name}.core.gz`)).bytes());

function load(bytes: Uint8Array) {
  const loaded = loadImage(bytes);
  if (loaded.kind !== "loaded") throw new Error(loaded.reason);
  return loaded.image;
}

test("a core dump is an image with the memory that it has, and not zeros for what Linux left out", async () => {
  const bytes = await open("threads");
  const { mappings, type } = load(bytes);
  expect(type).toBe("core");
  expect(mappings.filter(({ size, source }) => source === null || source.size !== size)).toEqual([]);
  const core = CoreDump.read(bytes) as CoreDump;
  for (const { address, source } of mappings) expect(core.read(address, 16)).toEqual(bytes.subarray(Number(source!.offset), Number(source!.offset) + 16));
  // The code of the program is only in its file.
  const code = core.regions.find(({ isCode, file }) => isCode && file?.path.endsWith("/threads"))!;
  expect(mappings.filter(({ address, size }) => code.start >= address && code.start < address + size)).toEqual([]);
});

test("each file and each stack of a core dump has a name", async () => {
  const { sections } = load(await open("threads"));
  expect(sections.map(({ name }) => name)).toEqual(["/tmp/fc/threads", "/usr/lib/x86_64-linux-gnu/libc.so.6", "/usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2", "[stack of thread 26164]", "[stack of thread 26165]"]);
});

test("a core dump that was cut has what is left", async () => {
  const bytes = await open("threads");
  const { mappings, diagnostics } = load(bytes.slice(0, bytes.length - 0x5000));
  expect(mappings.length).toBeGreaterThan(0);
  expect(diagnostics.length).toBeGreaterThan(0);
});

test("a note of the signal without all its bytes does not stop the reader", async () => {
  const bytes = (await open("threads")).slice();
  const view = new DataView(bytes.buffer);
  const SIGNAL = 0x53494749;
  // Each note has 12 bytes before its name.
  let at = Buffer.from(bytes.buffer).indexOf("CORE\0") - 12;
  const paddedAt = (place: number) => Math.ceil(view.getUint32(place, true) / 4) * 4;
  while (view.getUint32(at + 8, true) !== SIGNAL) at += 12 + paddedAt(at) + paddedAt(at + 4);
  view.setUint32(at + 4, 4, true);
  // The thread says the signal too.
  expect(load(bytes).type).toBe("core");
  expect((CoreDump.read(bytes) as CoreDump).signal).toMatchObject({ code: 0, address: null });
});
