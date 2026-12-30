import { expect, test } from "bun:test";
import type { Connected } from "../connect.ts";
import { Output } from "../output.ts";
import { splitProcesses, type Wants } from "./processes.ts";

function message(kind: string, id: number, data = "") {
  const head = Buffer.alloc(9, kind);
  head.writeUInt32LE(id, 1);
  head.writeUInt32LE(data.length, 5);
  return Buffer.concat([head, Buffer.from(data)]);
}

/** What `relay.c` says, and what it is told. */
function relay(wants?: Wants) {
  const told: string[] = [];
  let say: (bytes: Uint8Array) => void = () => {};
  let end = () => {};
  const all: Connected = {
    output: new Output(), ended: Promise.resolve(), interrupt: null,
    channel: { send: (bytes) => { told.push(Buffer.from(bytes).toString("latin1")); }, listen: (onBytes, onEnd) => { say = onBytes; end = onEnd; }, close: () => {} },
  };
  return { first: splitProcesses(all, wants), told, say: (...parts: Buffer[]) => say(Buffer.concat(parts)), end: () => end() };
}

function listen(connected: Connected) {
  const heard: string[] = [];
  connected.channel.listen((bytes) => heard.push(Buffer.from(bytes).toString()), () => heard.push("end"));
  return heard;
}

test("each process has its own connection, also when a message comes in pieces or before somebody listens", () => {
  const { first, told, say } = relay();
  const made: Connected[] = [];
  first.onFork = (connected) => made.push(connected);
  const heard = listen(first);
  say(message("o", 0, "0"), message("d", 0, "one"), message("o", 1, "0"), message("d", 1, "early"));
  const both = message("d", 0, "two");
  say(both.subarray(0, 4));
  say(both.subarray(4, 11));
  say(both.subarray(11), message("e", 1));
  expect(heard).toEqual(["one", "two"]);
  expect(listen(made[0]!)).toEqual(["early", "end"]);
  first.channel.send(Buffer.from("c"));
  first.interrupt!();
  made[0]!.interrupt!(); // it is over
  expect(told).toEqual([message("d", 0, "c"), message("i", 0)].map((part) => part.toString("latin1")));
});

test("a new process goes to the one that made it, and goes on alone when nobody wants those of that one", () => {
  const { first, told, say } = relay();
  const [ofFirst, ofSecond]: Connected[][] = [[], []];
  first.onFork = (connected) => ofFirst!.push(connected);
  say(message("o", 0, "0"), message("o", 1, "0"), message("o", 2, "1"));
  expect([ofFirst!.length, told]).toEqual([1, [message("d", 2, "$D#44").toString("latin1")]]);
  ofFirst![0]!.onFork = (connected) => ofSecond!.push(connected);
  say(message("o", 3, "1"), message("d", 3, "third"));
  expect([ofFirst!.length, ofSecond!.map(listen)]).toEqual([1, [["third"]]]);
});

test("a process that nobody wants goes on alone, and a signal that QEMU did not see is told", () => {
  const { first, told, say } = relay();
  const heard = listen(first);
  say(message("o", 0, "0"), message("o", 1, "0"), message("e", 0, "9"));
  expect(told).toEqual([message("d", 1, "$D#44").toString("latin1")]);
  expect(heard).toEqual(["$X09#c1", "end"]);
});

test("the files that the program left come at the end, also an empty one, and one that is not there has nothing", () => {
  let files: ReadonlyMap<number, Uint8Array> = new Map();
  const { say, end } = relay({ take: (all) => { files = all; } });
  say(message("o", 0, "0"), message("g", 0), message("g", 2), message("g", 2, "one "), message("g", 2, "two"));
  end();
  expect([...files].map(([line, bytes]) => [line, Buffer.from(bytes).toString()])).toEqual([[0, ""], [2, "one two"]]);
});

test("somebody hears that the program waits after its answers", () => {
  let times = 0;
  const { say } = relay({ onWait: () => { times++; } });
  say(message("o", 0, "0"), message("w", 0), message("w", 0));
  expect(times).toBe(2);
});
