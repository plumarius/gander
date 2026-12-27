import type { PeFile } from "./peFile.ts";

const WORD = 8;

/**
 * The rules of a PE file are not true in an epilogue, and Windows reads the instructions there: some `pop`, and then a `ret` or a jump out of the
 * function. Returns how many bytes of the stack are left until what `rsp` was before the call. null: the address is not in one, or it is at its first
 * instruction, where the rules are still true.
 * `isOutside`: whether a jump goes to the start of a function, this one too, or into another one.
 */
export function leftInEpilogue(file: PeFile, rva: number, isOutside: (to: number) => boolean): number | null {
  let at = rva;
  let left = WORD; // the address to return to
  for (;;) {
    const first = file.u8(at);
    const isLong = first === 0x41; // `pop r8` to `pop r15`
    const code = isLong ? file.u8(at + 1) : first;
    if (code < 0x58 || code > 0x5f || first === 0x5c) break; // `pop rsp` is not in an epilogue
    at += isLong ? 2 : 1;
    left += WORD;
  }
  return isEnd(file, at, isOutside) ? left : null;
}

function isEnd(file: PeFile, at: number, isOutside: (to: number) => boolean): boolean {
  const first = file.u8(at);
  if (first === 0xc3 || first === 0xc2) return true; // ret
  if (first === 0xf3) return file.u8(at + 1) === 0xc3; // rep ret
  if (first === 0xeb) return isOutside(at + 2 + ((file.u8(at + 1) << 24) >> 24)); // jmp
  if (first === 0xe9) return isOutside(at + 5 + (file.u32(at + 1) | 0));
  // jmp [rip + ...], and the ones with REX.W, which compilers only use to leave a function: `jmp rax` of a switch has no REX.W.
  if (first === 0xff) return file.u8(at + 1) === 0x25;
  return (first & 0xf8) === 0x48 && file.u8(at + 1) === 0xff && (file.u8(at + 2) & 0x38) === 0x20;
}
