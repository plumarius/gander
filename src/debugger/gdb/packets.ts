/** The packets of the GDB Remote Serial Protocol: `$text#checksum`. */

const START = 0x24; // $
const END = 0x23; // #
const ESCAPE = 0x7d; // }
const REPEAT = 0x2a; // *
/** What an escaped byte changes in its value. */
const ESCAPED = 0x20;
/** The count of a repeated letter is a printable letter, and this is the one for 0. */
const REPEAT_ZERO = 29;

/** What a client sends, without a packet, to stop a program that runs. */
export const INTERRUPT = Uint8Array.of(3);

/** Says that a packet arrived. */
export const CONFIRMATION = Uint8Array.of(0x2b); // +

/** `data`: bytes to add after the text. */
export function encodePacket(text: string, data: Uint8Array = new Uint8Array()): Uint8Array {
  const start = new TextEncoder().encode(text);
  // A loader sends whole files, so these loops do not make an iterator or call a function for each byte.
  let escaped = 0;
  for (let i = 0; i < data.length; i++) escaped += NEEDS_ESCAPE[data[i]!]!;
  const packet = new Uint8Array(start.length + data.length + escaped + 4);
  packet[0] = START;
  packet.set(start, 1);
  let at = start.length + 1;
  for (let i = 0; i < data.length; i++) {
    const byte = data[i]!;
    if (NEEDS_ESCAPE[byte] === 1) {
      packet[at++] = ESCAPE;
      packet[at++] = byte ^ ESCAPED;
    } else packet[at++] = byte;
  }
  let sum = 0;
  for (let i = 1; i < at; i++) sum = (sum + packet[i]!) & 0xff;
  packet[at] = END;
  packet.set(new TextEncoder().encode(sum.toString(16).padStart(2, "0")), at + 1);
  return packet;
}

/** 1 for the bytes that mean something else in a packet. */
const NEEDS_ESCAPE = new Uint8Array(256);
for (const byte of [START, END, ESCAPE, REPEAT]) NEEDS_ESCAPE[byte] = 1;

/** Puts together the packets that arrive in pieces, and gives the text of each one. */
export class PacketReader {
  private pieces: Uint8Array[] = [];
  private state: "outside" | "inside" | "checksum" = "outside";
  private checksumLeft = 0;

  *read(bytes: Uint8Array): Generator<string, void> {
    let at = 0;
    while (at < bytes.length) {
      if (this.state === "outside") {
        const start = bytes.indexOf(START, at); // anything else is a confirmation
        if (start < 0) return;
        this.state = "inside";
        at = start + 1;
      } else if (this.state === "inside") {
        const end = bytes.indexOf(END, at);
        this.pieces.push(bytes.slice(at, end < 0 ? undefined : end));
        if (end < 0) return;
        this.state = "checksum";
        this.checksumLeft = 2;
        at = end + 1;
      } else {
        // The connection does not change the bytes, so nothing checks the sum.
        const skipped = Math.min(this.checksumLeft, bytes.length - at);
        this.checksumLeft -= skipped;
        at += skipped;
        if (this.checksumLeft > 0) return;
        this.state = "outside";
        const packet = Buffer.concat(this.pieces);
        this.pieces = [];
        yield decode(packet);
      }
    }
  }
}

function decode(packet: Uint8Array): string {
  if (!packet.includes(ESCAPE) && !packet.includes(REPEAT)) return Buffer.from(packet).toString("latin1"); // the "latin1" of TextDecoder changes some bytes
  let text = "";
  for (let i = 0; i < packet.length; i++) {
    const byte = packet[i]!;
    if (byte === ESCAPE) text += String.fromCharCode((packet[++i] ?? 0) ^ ESCAPED);
    else if (byte === REPEAT) text += (text.at(-1) ?? "").repeat(Math.max(0, (packet[++i] ?? 0) - REPEAT_ZERO));
    else text += String.fromCharCode(byte);
  }
  return text;
}
