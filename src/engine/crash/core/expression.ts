export interface Machine {
  registers: readonly (bigint | null)[];
  /** The 8 bytes at an address. null: they are not known. */
  load(at: bigint): bigint | null;
  /** The value of rsp before the call to the function. Only the places of variables count from it. */
  frame?: bigint | null;
  /** Where the process has an address of the file. Only the places of variables have them. */
  toRun?(at: bigint): bigint | null;
  /** What a register had when the function started. */
  startValue?(register: number): bigint | null;
}

const unsigned = (value: bigint) => BigInt.asUintN(64, value);
const signed = (value: bigint) => BigInt.asIntN(64, value);

/** The constants, by their size in bytes. The negative ones have a sign. */
const CONSTANTS: Record<number, number> = { 0x08: 1, 0x09: -1, 0x0a: 2, 0x0b: -2, 0x0c: 4, 0x0d: -4, 0x0e: 8, 0x0f: -8 };
const UNARY: Record<number, (a: bigint) => bigint> = { 0x19: (a) => (signed(a) < 0n ? -a : a), 0x1f: (a) => -a, 0x20: (a) => ~a };
const BINARY: Record<number, (a: bigint, b: bigint) => bigint> = {
  0x1a: (a, b) => a & b, 0x1b: (a, b) => (b === 0n ? 0n : signed(a) / signed(b)), 0x1d: (a, b) => (b === 0n ? 0n : a % b), 0x26: (a, b) => signed(a) >> (b < 64n ? b : 63n), 0x1c: (a, b) => a - b, 0x1e: (a, b) => a * b, 0x21: (a, b) => a | b, 0x22: (a, b) => a + b,
  0x24: (a, b) => (b < 64n ? a << b : 0n), 0x25: (a, b) => (b < 64n ? a >> b : 0n), 0x27: (a, b) => a ^ b,
  0x29: (a, b) => BigInt(signed(a) === signed(b)), 0x2a: (a, b) => BigInt(signed(a) >= signed(b)), 0x2b: (a, b) => BigInt(signed(a) > signed(b)),
  0x2c: (a, b) => BigInt(signed(a) <= signed(b)), 0x2d: (a, b) => BigInt(signed(a) < signed(b)), 0x2e: (a, b) => BigInt(signed(a) !== signed(b)),
};

/** Computes an expression of DWARF, with the operations that assemblers and libc use to describe the stack, and compilers to describe variables. null: it cannot. */
export function evaluate(expression: Uint8Array, { registers, load, frame, toRun, startValue }: Machine, start: readonly bigint[] = []): bigint | null {
  const stack = [...start];
  const view = new DataView(expression.buffer, expression.byteOffset, expression.byteLength);
  let at = 0;
  const leb = (isSigned: boolean) => {
    let value = 0n;
    for (let shift = 0n; at < expression.length; shift += 7n) {
      const byte = expression[at++]!;
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return isSigned ? BigInt.asIntN(Number(shift) + 7, value) : value;
    }
    return 0n;
  };
  while (at < expression.length) {
    const code = expression[at++]!;
    let value: bigint | null | undefined;
    if (code >= 0x30 && code <= 0x4f) value = BigInt(code - 0x30);
    else if (code in CONSTANTS) {
      const size = CONSTANTS[code]!;
      const bytes = expression.subarray(at, at += Math.abs(size));
      value = bytes.reduceRight((sum, byte) => (sum << 8n) | BigInt(byte), 0n);
      if (size < 0) value = BigInt.asIntN(-size * 8, value);
    } else if (code >= 0x70 && code <= 0x8f) {
      const offset = leb(true);
      const register = registers[code - 0x70];
      value = register == null ? null : register + offset;
    } else if (Object.hasOwn(BINARY, code)) {
      const b = stack.pop();
      const a = stack.pop();
      value = a === undefined || b === undefined ? null : BINARY[code]!(a, b);
    } else if (Object.hasOwn(UNARY, code)) {
      const a = stack.pop();
      value = a === undefined ? null : UNARY[code]!(a);
    } else if (code === 0x06 || code === 0x94) {
      const from = stack.pop();
      value = from === undefined ? null : load(from);
      if (code === 0x94 && value !== null) value = BigInt.asUintN(8 * (expression[at++] ?? 0), value);
    } else if (code === 0x03 && at + 8 <= expression.length) {
      value = toRun?.(view.getBigUint64(at, true));
      at += 8;
    } else if (code === 0xa3 || code === 0xf3) {
      const size = Number(leb(false));
      value = startValue?.(expression[at]! - 0x50); // the reader only keeps the ones with a register
      at += size;
    } else if (code === 0x9c) value = frame;
    else if (code === 0x13 && stack.length > 1) {
      stack.pop();
      value = stack.pop();
    } else if (code === 0x14) value = stack.at(-2);
    else if (code === 0x15 && at < expression.length) value = stack.at(-1 - expression[at++]!);
    else if (code === 0x16 && stack.length > 1) value = stack.splice(-2, 1)[0];
    else if (code === 0x10) value = leb(false);
    else if (code === 0x11) value = leb(true);
    else if (code === 0x12) value = stack.at(-1);
    else if (code === 0x23) {
      const base = stack.pop();
      const offset = leb(false);
      value = base === undefined ? null : base + offset;
    }
    if (value == null) return null;
    stack.push(unsigned(value));
  }
  return stack.at(-1) ?? null;
}
