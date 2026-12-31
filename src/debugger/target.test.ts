import { expect, test } from "bun:test";
import { type Channel, address } from "../shared/index.ts";
import { Connection } from "./gdb/connection.ts";
import { PacketReader } from "./gdb/packets.ts";
import { Target } from "./target.ts";

/** Something that answers as gdbserver does. */
function connectTo(answers: Record<string, string>) {
  const asked: string[] = [];
  let end = () => {};
  const channel: Channel = {
    send: () => {},
    listen(onBytes, onEnd) {
      end = onEnd;
      const reader = new PacketReader();
      channel.send = (bytes) => {
        for (const text of reader.read(bytes)) {
          asked.push(text);
          queueMicrotask(() => onBytes(Buffer.from(`$${answers[text] ?? ""}#00`, "latin1")));
        }
      };
    },
    close: () => {},
  };
  return { asked, target: Target.connect(channel), end: () => end() };
}

const DESCRIPTION = {
  "qXfer:features:read:target.xml:0,10000": `m<target><xi:include href="core.xml"/>`,
  "qXfer:features:read:target.xml:26,10000": `l</target>`,
  "qXfer:features:read:core.xml:0,10000": `l<reg name="rax" bitsize="64"/><reg name="eflags" bitsize="32" regnum="17"/><reg name="cs" bitsize="32"/>`,
};

test("the registers are those that the target describes", async () => {
  const { target, asked } = connectTo({ ...DESCRIPTION, g: "0102030405060708aabbccdd11223344", "P12=01000000": "OK" });
  const registers = await (await target).registers();
  expect([...registers].map(([name, value]) => `${name} ${value.toHex()}`)).toEqual(["rax 0102030405060708", "eflags aabbccdd", "cs 11223344"]);
  expect(await (await target).setRegister("cs", Uint8Array.of(1, 0, 0, 0))).toBe(true);
  expect(asked.at(-1)).toBe("P12=01000000");
});

test("a target that does not change one register gets all of them, as gdbserver", async () => {
  const { target } = connectTo({ ...DESCRIPTION, g: "0102030405060708aabbccdd11223344", G01020304050607080900000011223344: "OK" });
  expect(await (await target).setRegister("eflags", Uint8Array.of(9, 0, 0, 0))).toBe(true);
  expect(await (await target).setRegister("cs", Uint8Array.of(1, 0, 0, 0))).toBe(false);
});

test("a target that does not take the bytes of memory as they are gets them as text, as QEMU", async () => {
  const { target } = connectTo({ ...DESCRIPTION, "M1000,2:0a0b": "OK" });
  expect(await (await target).write(address(0x1000n), Uint8Array.of(10, 11))).toBe(true);
  expect(await (await target).write(address(0x2000n), Uint8Array.of(10, 11))).toBe(false);
});

test("a register in a comment of the description does not exist", async () => {
  const { target } = connectTo({
    "qXfer:features:read:target.xml:0,10000": `l<reg name="gs" bitsize="32"/><!--reg name="cs_base" bitsize="64"/>\n<reg name="ss_base" bitsize="64"/--><reg name="fs_base" bitsize="32"/>`,
    g: "0102030405060708",
  });
  const registers = await (await target).registers();
  expect([...registers].map(([name, value]) => `${name} ${value.toHex()}`)).toEqual(["gs 01020304", "fs_base 05060708"]);
});

test("a target that only gives the signal says why it stopped too", async () => {
  const reasonOf = async (answer: string) => (await (await connectTo({ ...DESCRIPTION, c: answer }).target).run()).reason;
  expect(await reasonOf("T05swbreak:;thread:1;")).toEqual({ kind: "breakpoint" });
  expect(await reasonOf("S05")).toEqual({ kind: "step" });
  expect((await (await connectTo({ ...DESCRIPTION, s: "T0507:20efffffff7f0000;10:0912400000000000;thread:1;" }).target).step()).place).toEqual({ pc: address(0x401209n), stack: address(0x7fffffffef20n) });
  expect(await reasonOf("T0b06:0*,;thread:1;")).toEqual({ kind: "signal", signal: 11 });
});

test("memory that does not exist is not an error, and a target that ended is", async () => {
  const { target, end } = connectTo({ ...DESCRIPTION, "m1000,4": "E01", "m2000,4": "01020304" });
  const connected = await target;
  expect(await connected.read(address(0x1000n), 4)).toBeNull();
  expect(await connected.read(address(0x2000n), 4)).toEqual(Uint8Array.of(1, 2, 3, 4));
  const waiting = connected.run();
  end();
  expect(waiting).rejects.toThrow("ended");
  expect(connected.step()).rejects.toThrow("ended");
});

test("a target that needs confirmations gets one for each answer, and one question at a time", async () => {
  const sent: string[] = [];
  let answer = (_: string) => {};
  const channel: Channel = {
    send: (bytes) => void sent.push(Buffer.from(bytes).toString("latin1").replace(/#..$/, "")),
    listen: (onBytes) => { answer = (text) => onBytes(Buffer.from(`+$${text}#00`, "latin1")); },
    close: () => {},
  };
  const connection = new Connection(channel);
  const start = connection.stopConfirmations();
  answer(""); // it cannot
  await start;
  const both = Promise.all([connection.ask("m1000,1"), connection.ask("m2000,1")]);
  expect(sent).toEqual(["$QStartNoAckMode", "+", "$m1000,1"]);
  answer("01");
  expect(sent.slice(3)).toEqual(["+", "$m2000,1"]);
  answer("02");
  expect(await both).toEqual(["01", "02"]);
});

test("no question about memory has an answer that does not fit in a packet", async () => {
  const { target, asked } = connectTo({ ...DESCRIPTION, "qSupported:swbreak+;hwbreak+;qXfer:features:read+;xmlRegisters=i386": "PacketSize=8;qXfer:features:read+", "m1000,4": "01020304", "m1004,2": "0506" });
  expect(await (await target).read(address(0x1000n), 6)).toEqual(Uint8Array.of(1, 2, 3, 4, 5, 6));
  expect(asked.slice(-2)).toEqual(["m1000,4", "m1004,2"]);
});

test("the bytes about a process arrive as they are, also in parts", async () => {
  const { target } = connectTo({ ...DESCRIPTION, "qXfer:auxv:read::0,10000": "m\x80\x9f", "qXfer:auxv:read::2,10000": "l\xff" });
  expect((await (await target).about("auxv")).toHex()).toBe("809fff");
  expect(await (await target).about("siginfo")).toBeEmpty();
});

test("a target without a list of threads as a file, or the size of files, still gives them", async () => {
  const { target } = connectTo({
    ...DESCRIPTION, qfThreadInfo: "m01,02", qsThreadInfo: "l", "qThreadExtraInfo,01": Buffer.from("CPU#0").toString("hex"), "qThreadExtraInfo,02": Buffer.from("CPU#1").toString("hex"),
    "vFile:open:2f61,0,0": "F5", "vFile:pread:5,2000,0": "F3;abc", "vFile:close:5": "F0",
  });
  expect(await (await target).threads()).toEqual([{ id: "01", name: "CPU#0" }, { id: "02", name: "CPU#1" }]);
  expect(await (await target).readFile("/a")).toEqual(Buffer.from("abc"));
});

test("a target that checks a condition says what it left out, also when the program ends", async () => {
  const condition = { code: Uint8Array.of(3, 1), hits: 31 };
  const { target, asked } = connectTo({ ...DESCRIPTION, "QGander.if:1f;0301": "OK", "QGander.if:": "OK", c: "T05swbreak:;thread:1;gander.if:a,2,2a,29;", s: "W03;gander.if:ff,0,100;" });
  const connected = await target;
  expect([await connected.stopWhen(condition), await connected.stopWhen(null)]).toEqual([true, true]);
  expect(asked.slice(-2)).toEqual(["QGander.if:1f;0301", "QGander.if:"]);
  expect((await connected.run()).checked).toEqual({ leftOut: 10, unread: 2, hits: 42, hit: 41 });
  expect(await connected.step()).toMatchObject({ reason: { kind: "exited", code: 3 }, checked: { leftOut: 255, unread: 0, hits: 256, hit: null } });
  expect(await (await connectTo(DESCRIPTION).target).stopWhen(condition)).toBe(false); // another server
  await expect((await connectTo({ ...DESCRIPTION, "QGander.if:1f;0301": "E22" }).target).stopWhen(condition)).rejects.toThrow("does not understand");
});
