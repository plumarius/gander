import { afterEach, expect, test } from "bun:test";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROGRAM, serverCommand } from "../../debugger/testServer.ts";
import { openScreen } from "../testScreen.tsx";

const SIZE = { width: 130, height: 48 };
let screen: Awaited<ReturnType<typeof openScreen>>;
let isOpen = false;
let folder: string;
afterEach(async () => {
  if (isOpen) await screen.close();
  isOpen = false;
  await rm(folder, { recursive: true });
});

const title = (text: string) => text.split("\n")[0]!;

test("the program starts with the file, stops at a breakpoint, and ends with gander", async () => {
  folder = await mkdtemp(join(tmpdir(), "gander-"));
  const log = join(folder, "log");
  screen = await openScreen(PROGRAM, SIZE, null, { server: serverCommand("start-screen", log) });
  isOpen = true;
  await screen.until((text) => text.includes("Process") && text.includes("it is paused") && title(text).includes("_start"));
  await screen.type("g");
  await screen.typeAndEnter("twice");
  await screen.until((text) => title(text).includes("twice"));
  await screen.type("p");
  await screen.until("*┌ 1214");
  await screen.type("b");
  await screen.until("Only the emulator can go back");
  await screen.type("c");
  expect(await screen.until("1214<")).toMatch(/rdi +0x1/);
  await screen.type("p");
  await screen.until((text) => !text.includes("*┌"));
  await screen.type("s");
  await screen.until("1218<");
  await screen.close();
  isOpen = false;
  while (!(await Bun.file(log).exists())) await Bun.sleep(20);
  expect((await Bun.file(log).text()).split("\n").at(-1)).toBe("k");
}, 180_000);

test("a server that cannot be used is asked for again, with the problem", async () => {
  folder = await mkdtemp(join(tmpdir(), "gander-"));
  screen = await openScreen(PROGRAM, SIZE, null, { server: "echo no such machine >&2" });
  isOpen = true;
  expect(await screen.until("there is no debugger there: no such machine")).toContain("echo no such machine");
  await screen.escape();
  await screen.until((text) => !text.includes("no such machine"));
  await screen.control("d");
  await screen.until("Debug with qemu");
}, 180_000);

test("the process goes on from the file of a library, and stops there too", async () => {
  folder = await mkdtemp(join(tmpdir(), "gander-"));
  const server = serverCommand("library-screen", join(folder, "log"), "env -i gdbserver - ./fx/program");
  screen = await openScreen(join(PROGRAM, "../../core/program"), SIZE, null, { server });
  isOpen = true;
  await screen.until("it is paused");
  await screen.type("g");
  await screen.typeAndEnter("sub_1040");
  await screen.until((text) => title(text).includes("sub_1040"));
  await screen.type("p");
  await screen.until("*┌ 1040");
  await screen.type("c");
  await screen.until("1040<");
  await screen.click("walk", "main");
  await screen.until((text) => title(text).includes("walk") && text.includes("libwalk.so"));
  await screen.type("j"); // the instruction after the call
  await screen.type("p");
  await screen.until("*│ 1035");
  await screen.type("c");
  await screen.until("1035<");
  await screen.type("c");
  await screen.until((text) => title(text).includes("sub_1040") && text.includes("1040<"));
}, 180_000);

test("a click on another thread shows its calls", async () => {
  folder = await mkdtemp(join(tmpdir(), "gander-"));
  const server = serverCommand("threads-screen", join(folder, "log"), "env -i gdbserver - ./threads");
  screen = await openScreen(join(PROGRAM, "../threads"), SIZE, null, { server });
  isOpen = true;
  await screen.until("it is paused");
  await screen.type("g");
  await screen.typeAndEnter("work");
  await screen.until((text) => title(text).includes("work"));
  await screen.type("p");
  await screen.type("c");
  expect(await screen.until("1246<")).toMatch(/Calls of threads \d+[\s\S]*worker\+0x16[\s\S]*Other threads[\s\S]*a<sleeper>/);
  await screen.click("a<sleeper>", "main");
  await screen.until((text) => /another thread stopped, in\s+libc.so.6[\s\S]*Calls of a<sleeper> \d+[\s\S]*sleeper\+0x/.test(text));
}, 180_000);

test("a library that is not here comes from the computer of the process", async () => {
  folder = await mkdtemp(join(tmpdir(), "gander-"));
  const program = join(folder, "program");
  await copyFile(join(PROGRAM, "../../core/program"), program);
  screen = await openScreen(program, SIZE, null, { server: serverCommand("library-remote-screen", join(folder, "log"), "env -i gdbserver - ./fx/program") });
  isOpen = true;
  await screen.until("it is paused");
  await screen.type("g");
  await screen.typeAndEnter("sub_1080");
  await screen.until((text) => title(text).includes("sub_1080"));
  await screen.click("call     walk");
  await screen.enter();
  await screen.until((text) => title(text).includes("walk") && text.includes("libwalk.so"));
}, 180_000);

test("a value of the stack goes to the memory of the process, and a pointer in it to the next one", async () => {
  folder = await mkdtemp(join(tmpdir(), "gander-"));
  screen = await openScreen(PROGRAM, SIZE, null, { server: serverCommand("start-memory-screen", join(folder, "log")) });
  isOpen = true;
  await screen.until("it is paused");
  await screen.alt("m");
  await screen.until("Memory  [stack]");
  await screen.click("0x7fffffffe"); // a register or a value that points to the stack
  await screen.until((text) => /7fffffffe\w+ {2}/.test(text));
  await screen.type("s");
  await screen.until("1124<");
  await screen.alt("m");
  await screen.until((text) => !text.includes("Memory  "));
  await screen.alt("m"); // it answers after the questions that the step made
  await screen.until("Memory  [stack]");
}, 180_000);
