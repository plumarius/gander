import { type MemoryAnswer, type ProgramStop, type StopBlock, systemCallName, type Write } from "../../engine/index.ts";
import { hex } from "../../shared/index.ts";
import { Item, type Row } from "../output.ts";
import { answerItem } from "./answers.ts";

/** One stop of the program of `run`. */
export function describeStop({ address, calls, registers, memory, written, block, answers, ...stop }: ProgramStop): Row {
  const { process, stopped, variables, threads, output, notes } = stop;
  return {
    process, stopped, address: address && hex(address),
    written: written && writtenItem(written),
    block: block && blockItem(block),
    calls: calls.map(({ where, address }) => new Item({ where, address: address && hex(address) }, address === null || where === hex(address) ? where : `${where}  ${hex(address)}`)),
    variables,
    registers: registers.map(({ label, value, meaning }) => new Item({ name: label, value, meaning }, `${label} = ${value}${meaning === null ? "" : `  ${meaning}`}`)),
    memory: memory.map(memoryItem),
    threads, output, answers: answers.map(answerItem), notes,
  };
}

/** Such as `0x4052a0, 24 bytes, given to parse+0x12, freed by drop+0x9`. */
function blockItem({ at, size, givenTo, freedBy }: StopBlock): Item {
  return new Item({ address: hex(at), size: Number(size), givenTo, freedBy }, `${hex(at)}, ${size} bytes, given to ${givenTo}${freedBy === null ? "" : `, freed by ${freedBy}`}`);
}

/** Such as `counter = 0x4c5010: 01 00 00 00 -> 02 00 00 00`. */
function writtenItem({ name, at, size, before, after, call }: Write): Item {
  const [old, now] = [before, after].map((bytes) => (bytes === null ? "(no memory)" : spaced(bytes)));
  return new Item(
    { name, address: hex(at), size, before: before && before.toHex(), after: after && after.toHex(), call: call === null ? null : systemCallName(call) },
    `${name === hex(at) ? name : `${name} = ${hex(at)}`}: ${old} -> ${now}${old === now ? " (the same)" : ""}`,
  );
}

const spaced = (bytes: Uint8Array) => bytes.toHex().replace(/(..)(?=.)/g, "$1 ");

/** The bytes in one line as in a hex dump, or one line for each instruction. Only their number when they are in a file. */
function memoryItem({ read, file, address, bytes, cutFrom, code, problem }: MemoryAnswer): Item {
  const at = address && hex(address);
  const place = at === null || read === at ? read : `${read} = ${at}`;
  const cut = bytes === null || cutFrom === null ? "" : ` (only the first ${bytes.length} of ${cutFrom})`;
  if (file !== null) return new Item({ read, address: at, file, size: bytes && bytes.length, problem }, `${place}: ${problem ?? `${file} has the ${bytes!.length} bytes${cut}`}`);
  const letters = bytes && Buffer.from(bytes).toString("latin1").replace(/[^ -~]/g, ".");
  const answer = { read, address: at, bytes: bytes && bytes.toHex(), text: letters, code: code.map((line) => ({ ...line, address: hex(line.address) })), problem };
  if (problem !== null) return new Item(answer, `${place}: ${problem}`);
  if (bytes) return new Item(answer, `${place}: ${spaced(bytes)}  ${letters}${cut}`);
  return new Item(answer, [`${place}, as code:`, ...code.map(({ address, instruction, note }) => `    ${hex(address)}  ${instruction}${note === null ? "" : `  ; ${note}`}`)].join("\n"));
}
