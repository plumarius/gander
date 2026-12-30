import { expect, test } from "bun:test";
import { PROGRAM } from "../../debugger/testServer.ts";
import { hex } from "../../shared/index.ts";
import { functionNamed, inProgram, open, stopAt } from "./testProgram.ts";

const HEAP = "next to a block of malloc, or in one that is free";

test("what the program did not get to is there once with each of its names, and a place with two names has the last one", () => {
  const entry = open.image.entry!;
  const points = stopAt(open, PROGRAM, "syscall:write", "syscall:connect", "syscall:connect", "bad-read", "write:handled:4", "main", "_start", hex(entry), "main");
  expect(points.nameOf(inProgram(entry))).toBe(hex(entry));
  expect(points.missed).toEqual(["get to main", "get to _start", `get to ${hex(entry)}`, "write to handled", `read ${HEAP}`, "get to syscall:write", "get to syscall:connect"]);
  points.gotTo({ kind: "entersSystem", call: 1 }, null);
  points.gotTo({ kind: "breakpoint" }, inProgram(functionNamed("main")));
  expect(points.missed).toEqual(["get to _start", `get to ${hex(entry)}`, "write to handled", `read ${HEAP}`, "get to syscall:connect"]);
  points.gotTo({ kind: "breakpoint" }, inProgram(entry));
  expect(points.missed).toEqual(["write to handled", `read ${HEAP}`, "get to syscall:connect"]);
});

test("a crash can come from a bad use that gander does not see only when it saw none", () => {
  const points = stopAt(open, PROGRAM, "bad-read", "bad-write");
  expect([...points.missedUses]).toEqual(["read", "write"]);
  points.gotTo({ kind: "badUse", how: "read", address: open.image.entry!, size: 1, block: null, call: null }, null);
  expect([...points.missedUses]).toEqual([]);
  expect(points.missed).toEqual([`write ${HEAP}`]);
});
