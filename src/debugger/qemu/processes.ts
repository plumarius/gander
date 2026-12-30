import type { Channel } from "../../shared/index.ts";
import type { Connected } from "../connect.ts";
import { encodePacket } from "../gdb/packets.ts";
import { type Recorded, readRecorded } from "./recorded.ts";

/** A letter, the number of the process, and the size of the data that follows. */
const HEADER = 9;
/** What the relay takes in one message. */
const MAX_DATA = 65536;

/** One process of those that share the connection of `relay.c`. */
interface Line { connected: Connected; receive: (bytes: Uint8Array) => void; end: () => void }

/** What somebody wants to know besides the connections. */
export interface Wants {
  /** Gets what all the processes did, before the end of the connection. */
  record?: ((recorded: Recorded) => void) | null;
  /** Gets the files that they left, with the number of the line in GANDER_GET. */
  take?: ((files: ReadonlyMap<number, Uint8Array>) => void) | null;
  /** As in `QemuProgram`. */
  onWait?: (() => void) | null;
  /** Gets what happened to each peer, before the end of the connection: its number, and what talk.c wrote. */
  onMet?: ((peer: number, how: string) => void) | null;
  /** Gets what the program answered to each `send`, before the end of the connection: the number of the peer, and the pieces that talk.c wrote. */
  onHeard?: ((peer: number, pieces: Uint8Array) => void) | null;
}

/**
 * Makes a connection for each process of a program from the one that `relay.c` has. The answer is the one of the first process,
 * and the `onFork` of each one gets those that it made.
 */
export function splitProcesses(all: Connected, { record = null, take = null, onWait = null, onMet = null, onHeard = null }: Wants = {}): Connected {
  const lines: Line[] = [];
  const recorded = { f: [] as Uint8Array[], b: [] as Uint8Array[], c: [] as Uint8Array[] };
  const files = new Map<number, Uint8Array[]>();
  const heard = new Map<number, Uint8Array[]>();
  const tell = (kind: "d" | "i", id: number, data: Uint8Array = new Uint8Array()) => {
    const message = Buffer.alloc(HEADER + data.length, kind);
    message.writeUInt32LE(id, 1);
    message.writeUInt32LE(data.length, 5);
    message.set(data, HEADER);
    all.channel.send(message);
  };
  const lineOf = (id: number, close: () => void): Line => {
    const ended = Promise.withResolvers<void>();
    let onBytes: ((bytes: Uint8Array) => void) | null = null;
    let onEnd = () => {};
    let isOver = false;
    const early: Uint8Array[] = []; // it can come before somebody listens
    const channel: Channel = {
      send: (bytes) => { for (let at = 0; at < bytes.length && !isOver; at += MAX_DATA) tell("d", id, bytes.subarray(at, at + MAX_DATA)); },
      listen(bytesListener, endListener) {
        onBytes = bytesListener;
        onEnd = endListener;
        for (const bytes of early.splice(0)) onBytes(bytes);
        if (isOver) onEnd();
      },
      close,
    };
    return {
      connected: { channel, output: all.output, ended: ended.promise, interrupt: () => { if (!isOver) tell("i", id); } },
      receive: (bytes) => { if (onBytes) onBytes(bytes); else early.push(bytes); },
      end() {
        if (isOver) return;
        isOver = true;
        onEnd();
        ended.resolve();
      },
    };
  };
  const first = lineOf(0, () => all.channel.close());
  // The program can write until the end of the whole connection.
  first.connected.ended = all.ended;
  if (record ?? take ?? onMet ?? all.recorded) first.connected.recorded = all.ended;
  lines.push(first);
  let rest = Buffer.alloc(0);
  all.channel.listen((bytes) => {
    rest = Buffer.concat([rest, bytes]);
    while (rest.length >= HEADER) {
      const [kind, id, size] = [String.fromCharCode(rest[0]!), rest.readUInt32LE(1), rest.readUInt32LE(5)];
      if (rest.length < HEADER + size) return;
      const data = new Uint8Array(rest.subarray(HEADER, HEADER + size));
      rest = rest.subarray(HEADER + size);
      if (kind === "o" && id > 0) {
        const line = (lines[id] = lineOf(id, () => {}));
        const { onFork } = lines[Number(Buffer.from(data).toString())]!.connected;
        if (onFork) onFork(line.connected);
        else line.connected.channel.send(encodePacket("D"));
      } else if (kind === "d") {
        lines[id]?.receive(data);
      } else if (kind === "e") {
        // A signal that QEMU cannot see also ends it, such as SIGKILL, and then nobody told it to the debugger.
        if (size > 0) lines[id]?.receive(encodePacket(`X${Number(Buffer.from(data).toString()).toString(16).padStart(2, "0")}`));
        lines[id]?.end();
      } else if (kind === "f" || kind === "b" || kind === "c") {
        recorded[kind].push(data);
      } else if (kind === "w") {
        onWait?.();
      } else if (kind === "n") {
        onMet?.(id, Buffer.from(data).toString());
      } else if (kind === "g" || kind === "a") {
        const all = kind === "g" ? files : heard;
        all.set(id, [...all.get(id) ?? [], data]);
      }
    }
  }, () => {
    record?.(readRecorded(Buffer.concat(recorded.f).toString(), Buffer.concat(recorded.b), Buffer.concat(recorded.c).toString()));
    take?.(new Map([...files].map(([id, parts]) => [id, Buffer.concat(parts)])));
    for (const [id, parts] of heard) onHeard?.(id, Buffer.concat(parts));
    for (const line of lines) line.end();
  });
  return first.connected;
}
