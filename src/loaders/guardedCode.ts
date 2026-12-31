import { address, type Address } from "../shared/index.ts";
import type { Cursor } from "./cursor.ts";
import type { GuardedCode } from "./image/codeExtent.ts";

/** Reads the calls that can throw, and where each one continues. Most languages use this format, and GCC also in Windows. */
export function readGuardedCode(cursor: Cursor, start: Address): GuardedCode[] {
  const base = cursor.pointer(cursor.u8()) ?? start;
  if (cursor.u8() !== 0xff) cursor.uleb(); // where the types of the exceptions are
  const encoding = cursor.u8() & 0x0f;
  const size = Number(cursor.uleb());
  const end = cursor.offset + size;
  const found: GuardedCode[] = [];
  while (cursor.offset < end) {
    const from = cursor.value(encoding);
    const size = cursor.value(encoding);
    const pad = cursor.value(encoding);
    cursor.uleb(); // what to do with the exception
    if (pad !== 0n) found.push({ start: address(BigInt.asUintN(64, start + from)), size, landingPad: address(BigInt.asUintN(64, base + pad)) });
  }
  return found;
}
