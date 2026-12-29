import { hex } from "../../shared/index.ts";

/** Sizes and masks are easier to read in hexadecimal, and small numbers are the same in both. */
export const integerText = (value: bigint) => (value < 10n ? String(value) : hex(value));

/** Programs use few smaller numbers. It is more often an error code of Windows, such as 0x80070057, whose type is `long`. */
export const isLikeCode = (signed: bigint): boolean => signed < -0x10000n;
