import { quoteWord } from "../../engine/index.ts";

/** A word for a command that the user can copy, with quotes only when the shell needs them. */
export const shellWord = (word: string): string => (/^[\w./:=+@%,-]+$/.test(word) ? word : quoteWord(word));
