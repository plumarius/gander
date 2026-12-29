/**
 * C has one place for the names of all enums and functions, and the metadata uses some names many times: `Network` is a value of several enums.
 * A repeated one is compiled with a prefix, and the debug information then gets the real name back.
 */
let count = 0;

export const renamed = (name: string) => `gander_renamed_${++count}_${name}`;

/** Writes the real name where the longer one was, so that all the offsets stay. `strings`: the ones of `.debug_str`. */
export function restoreNames(strings: Buffer): Buffer {
  const text = strings.toString("latin1").replace(/(?<=^|\0)gander_renamed_\d+_([^\0]*)/g, (whole, name: string) => name.padEnd(whole.length, "\0"));
  return Buffer.from(text, "latin1");
}
