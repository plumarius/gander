import { afterEach, expect, test } from "bun:test";
import { startEmulator } from "../../emulator/index.ts";
import { openScreen } from "../testScreen.tsx";

const channel = startEmulator();
const isBuilt = !("problem" in channel);
if (isBuilt) channel.close();
const emulatorTest = test.skipIf(!isBuilt);

let screen: Awaited<ReturnType<typeof openScreen>>;
afterEach(async () => { await screen.close(); });

const title = (text: string) => text.split("\n")[0]!;
/** What the panel shows for a register or a place of the stack. */
const valueOf = (text: string, label: string) => new RegExp(`(?:^|\\s)${label.replace("+", "\\+")} +(.*)$`, "m").exec(text)?.[1]?.replace("█", "").trim(); // the bar to scroll is at the right

async function openFunction(name: string, start: string) {
  screen = await openScreen("emulate.so", { width: 130, height: 48 });
  await screen.until("functions");
  await screen.type("g");
  await screen.typeAndEnter(name);
  await screen.until((text) => title(text).includes(start));
  await screen.type("m");
  await screen.until("Emulate ");
}

emulatorTest("a function runs step by step, forward and back, with its registers", async () => {
  await openFunction("upper", "void upper");
  await screen.typeAndEnter('"ab c"');
  const start = await screen.until("Registers");
  expect(valueOf(start, "rdi")).toMatch(/^0x\w+ argument 1 "ab c"$/);
  expect(valueOf(start, "+0")).toMatch(/the caller$/);
  expect(start).toContain("0 instructions");
  await screen.type("s");
  await screen.until(" 1 instructions");
  await screen.type("b");
  await screen.until(" 0 instructions");
  await screen.type("c");
  expect(await screen.until("it returned")).not.toContain("result"); // it gives nothing back
}, 180_000);

emulatorTest("a step over runs what the function calls, and an import asks for its result", async () => {
  await openFunction("process", "int process");
  await screen.enter();
  await screen.until(" 0 instructions");
  await screen.type("c");
  await screen.until("getppid calls getppid(");
  await screen.type("s");
  await screen.until("What getppid gives back");
  await screen.typeAndEnter("\x7fmany");
  await screen.until("many is not a whole number");
  await screen.typeAndEnter("\x7f\x7f\x7f\x7f41");
  expect(valueOf(await screen.until("it is paused"), "rax")).toBe("0x29");
  await screen.type("c");
  await screen.until("result 42");
  await screen.type("d");
  await screen.until((text) => !text.includes("Registers"));
}, 180_000);

emulatorTest("a function that never ends stops when the user says so", async () => {
  await openFunction("spin", "void spin");
  await screen.enter();
  await screen.until(" 0 instructions");
  await screen.type("c");
  await screen.until("it runs");
  await screen.type("d");
  await screen.until("it was stopped while it ran");
}, 180_000);

emulatorTest("a step out runs until the caller, and from the first function until the end", async () => {
  await openFunction("depth", "int depth");
  await screen.typeAndEnter("2");
  await screen.until(" 0 instructions");
  await screen.type("p");
  await screen.type("c");
  await screen.until((text) => /Calls\s[\s\S]*\bdepth\s[\s\S]*\bdepth\+0x/.test(text));
  await screen.type("p");
  await screen.type("w");
  expect(valueOf(await screen.until((text) => !/ 0 instructions/.test(text) && valueOf(text, "rax") === "0x1"), "rax")).toBe("0x1");
  await screen.type("w");
  await screen.until("result 2");
}, 180_000);

emulatorTest("a click on a register shows its memory, which stays there while the function runs", async () => {
  await openFunction("upper", "void upper");
  await screen.typeAndEnter('"ab c"');
  await screen.click('argument 1 "ab c"');
  await screen.until((text) => /Memory {2}argument 1 /.test(text) && /61 62 20 63 00 00/.test(text));
  for (let steps = 1; steps <= 12; steps++) {
    await screen.type("s");
    await screen.until(` ${steps} instructions`);
  }
  await screen.until("41 62 20 63 00 00"); // it wrote the first letter
  await screen.type("g");
  await screen.typeAndEnter("rsp+0x8");
  await screen.until("Memory  stack");
  await screen.escape();
  await screen.until("Memory  argument 1");
  await screen.escape();
  await screen.until((text) => !text.includes("Memory"));
  await screen.type("h"); // the bytes of the code, as they are in memory
  await screen.until("Memory  emulate.so");
  await screen.type("c");
  await screen.until((text) => text.includes("it returned") && !text.includes("Memory"));
}, 180_000);
