import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { startEmulator } from "../../emulator/index.ts";

const FIXTURES = join(import.meta.dir, "../../../tests/fixtures/pe");
/** Built from jumps.c. */
const PROGRAM = join(FIXTURES, "jumps.dll");
const folder = await mkdtemp(join(tmpdir(), "gander-windows-jumps-"));
afterAll(() => rm(folder, { recursive: true }));

const channel = startEmulator();
const isBuilt = !("problem" in channel);
if (isBuilt) channel.close();
const emulatorTest = test.skipIf(!isBuilt);

async function gander(command: string, ...args: string[]) {
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "../main.ts"), command, PROGRAM, ...args, "--json"], {
    cwd: folder, env: { ...process.env, XDG_CACHE_HOME: folder, XDG_DATA_HOME: folder }, stdout: "pipe", stderr: "inherit",
  });
  return JSON.parse(await text(run.stdout)).answer;
}
/** The result as a number of 32 bits, or why the function stopped and where. */
async function emulate(name: string, ...args: string[]) {
  const { stopped, where, result } = await gander("emulate", name, ...args);
  return stopped === "it returned" ? Number(result) | 0 : `${where}: ${stopped}`;
}

emulatorTest("longjmp goes back over two functions, and setjmp gives its value", async () => {
  expect(await emulate("jump", "7")).toBe(72);
  expect(await emulate("jump", "0")).toBe(12); // setjmp never gives 0 for a jump
  expect(await emulate("jump_again")).toBe(36);
  expect(await emulate("jump", "7", "--libraries", join(FIXTURES, "runtime"))).toBe(72); // the runtime of Microsoft next to it needs a real system
});

emulatorTest("after a jump, each register that a function has to keep has its value of setjmp", async () => {
  expect(await emulate("registers")).toBe(0xfffff); // one bit for each register
});

emulatorTest("a buffer that is too small stops at its end, and an error after a jump is of the function that made it", async () => {
  expect(await emulate("save", "zeros:256")).toBe(0);
  expect(await emulate("save", "zeros:240")).toMatch(/^save\+0x\w+: __intrinsic_setjmp writes argument 1\+0xf0, and argument 1 has 240 bytes$/);
  expect(await emulate("copy_after", "zeros:7")).toMatch(/^copy_after\+0x\w+: memcpy writes argument 1\+0x7, and argument 1 has 7 bytes$/);
});

emulatorTest("a function whose caller has the setjmp stops at longjmp, which is no bug", async () => {
  expect(await emulate("read_header", "text:bad")).toMatch(/^sub_\w+\+0x\w+: it calls the import longjmp$/);
  const { places, unfinished } = await gander("fuzz", "read_header", "text", "--seconds", "0.5");
  expect({ places, unfinished }).toEqual({ places: null, unfinished: [expect.objectContaining({ stopped: "it calls the import longjmp" })] });
});

emulatorTest("an input that a function rejects with longjmp is no finding, and a write over the end is one", async () => {
  expect(await emulate("read_image", "text:bad", "3", "1")).toBe(-1);
  await Bun.write(join(folder, "seed.bin"), "IMG\x02ab");
  const fuzz = (isCareful: string) => gander("fuzz", "read_image", "input", "size", isCareful, "--seed", "seed.bin", "--seconds", "1");
  expect((await fuzz("1")).places).toBeNull();
  const { places } = await fuzz("0");
  expect(places).toHaveLength(1);
  expect(places[0].stopped).toMatch(/^memcpy writes \w+ \(malloc\), right after the 16 bytes that malloc gave$/);
});
