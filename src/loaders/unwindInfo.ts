import { CallFrames } from "./elf/callFrames.ts";
import type { Image } from "./image/image.ts";
import type { UnwindInfo } from "./image/unwindInfo.ts";
import { readCodeRules } from "./pe/index.ts";

/** `bytes`: the ones that `loadImage` gave with the image. */
export const readUnwindInfo = ({ details }: Image, bytes: Uint8Array): UnwindInfo => (details.format === "pe" ? readCodeRules(bytes) : CallFrames.read(bytes));
