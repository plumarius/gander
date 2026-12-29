const POINTER_SIZE = 8;
const MIN_TEXT = 4;

const isLetter = (byte: number | undefined) => byte !== undefined && byte >= 0x20 && byte < 0x7f;

/** The last letters of a text and the zeros after them, as `EAD` in `NOT_DEAD`, are a small address. The 4 bytes before a real pointer are almost never letters. */
export function isEndOfText(bytes: Uint8Array, at: number): boolean {
  let end = at;
  while (isLetter(bytes[end])) end++;
  if (end === at || end >= at + POINTER_SIZE) return false;
  for (let i = end; i < at + POINTER_SIZE; i++) if (bytes[i] !== 0) return false;
  for (let i = 1; i <= MIN_TEXT; i++) if (!isLetter(bytes[at - i])) return false;
  return true;
}
