import { REGISTERS } from "../run/liveValues.ts";
import type { Moment } from "./evaluate.ts";
import { CALCULATIONS, COMPARISONS, type NumberOperation, TEXT_COMPARISONS, type TruthOperation } from "./operations.ts";

/** In the order of `Op` in our QEMU. */
const OPERATIONS = ["unknown", "constant", "register", "hit", "read", "signed", "negative", ...CALCULATIONS, ...COMPARISONS, ...TEXT_COMPARISONS.map((operator) => `text ${operator}` as const), "&&", "||"] as const;
/** In the order of GDB, which our QEMU uses. */
const REGISTER_NUMBERS = [...REGISTERS, "rip"];
/** A packet of QEMU has 4096 letters, and each byte takes two. */
const MAX_SIZE = 2000;
/** How many values our QEMU can keep at the same time. */
const MAX_DEPTH = 32;

/** `depth`: how many values it keeps at the same time. null: QEMU cannot do it. */
type Code = { bytes: readonly number[]; depth: number } | null;

/** The code that our QEMU runs at each breakpoint, where each operation comes after its values. null: QEMU cannot check it, and gander has to. */
export function encode(condition: TruthOperation, toProcess: Moment["toProcess"]): Uint8Array | null {
  const code = codeOfTruth(condition, toProcess);
  return code !== null && code.depth <= MAX_DEPTH && code.bytes.length <= MAX_SIZE ? Uint8Array.from(code.bytes) : null;
}

function codeOfTruth(operation: TruthOperation, toProcess: Moment["toProcess"]): Code {
  switch (operation.kind) {
    case "compare": return after([codeOfNumber(operation.left, toProcess), codeOfNumber(operation.right, toProcess)], operation.operator);
    case "compareText": {
      const { at, operator, wanted } = operation;
      return wanted.length > MAX_SIZE ? null : after([codeOfNumber(at, toProcess)], `text ${operator}`, [wanted.length & 0xff, wanted.length >> 8, ...wanted]);
    }
    case "join": return after([codeOfTruth(operation.left, toProcess), codeOfTruth(operation.right, toProcess)], operation.operator);
  }
}

function codeOfNumber(operation: NumberOperation, toProcess: Moment["toProcess"]): Code {
  switch (operation.kind) {
    case "constant": return codeOfConstant(operation.value);
    case "inFile": {
      const at = toProcess(operation.at);
      return at === null ? after([], "unknown") : codeOfConstant(at);
    }
    case "register": return after([], "register", [REGISTER_NUMBERS.indexOf(operation.name), operation.first, operation.size]);
    case "hit": return after([], "hit");
    case "read": return after([codeOfNumber(operation.at, toProcess)], "read", [operation.size, operation.hasSign ? 1 : 0]);
    case "signed": return after([codeOfNumber(operation.of, toProcess)], "signed", [operation.size]);
    case "negative": return after([codeOfNumber(operation.of, toProcess)], "negative");
    case "calculate": return after([codeOfNumber(operation.left, toProcess), codeOfNumber(operation.right, toProcess)], operation.operator);
  }
}

const codeOfConstant = (value: bigint): Code =>
  value === BigInt.asUintN(64, value) ? after([], "constant", new Uint8Array(new BigUint64Array([value]).buffer)) : null;

/** An operation after the code of its values. The first ones wait while the code of the next one runs. */
function after(values: readonly Code[], operation: (typeof OPERATIONS)[number], more: Iterable<number> = []): Code {
  const codes = values.filter((code) => code !== null);
  if (codes.length < values.length) return null;
  return { bytes: [...codes.flatMap(({ bytes }) => bytes), OPERATIONS.indexOf(operation), ...more], depth: Math.max(1, ...codes.map(({ depth }, index) => index + depth)) };
}
