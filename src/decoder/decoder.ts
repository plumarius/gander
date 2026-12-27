import { join } from "node:path";
import type { Address } from "../shared/index.ts";
import type { Instruction, InstructionText } from "./instruction.ts";
import { readRecord, RECORD_SIZE } from "./record.ts";

const MAX_RECORDS = 256;
const TEXT_SIZE = 256;

interface Exports {
  memory: WebAssembly.Memory;
  malloc(size: number): number;
  decode_block(code: number, length: number, address: bigint, records: number, capacity: number): number;
  format(code: number, length: number, address: bigint, text: number): void;
  _initialize(): void;
}

/** A range of code that is ready to decode. Offsets count from its first byte. */
export interface LoadedCode {
  /**
   * The instructions from an offset until the code cannot continue at the next one. A long
   * block comes in parts: then the last instruction continues at the next offset.
   */
  block(offset: number): Instruction[];
  text(offset: number): InstructionText;
}

export interface Decoder { load(start: Address, bytes: Uint8Array): LoadedCode }

let compiled: Promise<WebAssembly.Module> | undefined;
const compile = async () => WebAssembly.compile(await Bun.file(join(import.meta.dir, "capstone/capstone.wasm")).arrayBuffer());

export async function openDecoder(): Promise<Decoder> {
  const module = await (compiled ??= compile());
  // The C library asks for functions to write files. Capstone only uses them to report its own bugs.
  const imports: Record<string, Record<string, () => number>> = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module)) (imports[from] ??= {})[name] = () => 0;
  const exports = (await WebAssembly.instantiate(module, imports)).exports as unknown as Exports;
  exports._initialize();
  const records = exports.malloc(RECORD_SIZE * MAX_RECORDS);
  const text = exports.malloc(TEXT_SIZE);

  return {
    load(start, bytes) {
      const code = exports.malloc(bytes.length);
      new Uint8Array(exports.memory.buffer).set(bytes, code);
      return {
        block(offset) {
          const count = exports.decode_block(code + offset, bytes.length - offset, start + BigInt(offset), records, MAX_RECORDS);
          const view = new DataView(exports.memory.buffer, records);
          return Array.from({ length: count }, (_, i) => readRecord(view, i * RECORD_SIZE, offset));
        },
        text(offset) {
          exports.format(code + offset, bytes.length - offset, start + BigInt(offset), text);
          const [mnemonic, operands] = new TextDecoder().decode(new Uint8Array(exports.memory.buffer, text, TEXT_SIZE)).split("\0");
          return { mnemonic: mnemonic!, operands: operands! };
        },
      };
    },
  };
}
