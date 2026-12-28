import type { Register } from "../../decoder/index.ts";
import type { Convention } from "./convention.ts";

const WORD = 8;

/** On the stack, the bytes from where `rsp` is before the call. */
export type ArgumentPlace = { register: Register } | { stack: number };
/** `vector`: the number of an xmm register. */
export type AnyPlace = ArgumentPlace | { vector: number };

/** What decides the place of an argument. "memory": it is always on the stack. `align`: of its place there, in bytes. It has one word, aligned to a word, when it says nothing else. */
export interface ArgumentShape { kind: "general" | "float" | "memory"; words?: number; align?: number; /** It has the address of the argument. */ isPointer?: boolean }

/** The place of each argument of a call, in order. One with several registers has the first one here. */
export function assign({ arguments: registers, floatArguments, byPosition = false, stackStart = 0 }: Pick<Convention, "arguments" | "floatArguments" | "byPosition" | "stackStart">, shapes: readonly ArgumentShape[]): AnyPlace[] {
  let [general, floats, stack] = [0, 0, stackStart];
  return shapes.map(({ kind, words = 1, align = WORD }, position) => {
    if (byPosition) general = floats = position;
    if (kind === "general" && general + words <= registers.length) {
      const place = { register: registers[general]! };
      general += words;
      return place;
    }
    if (kind === "float" && floats < floatArguments) return { vector: floats++ };
    // All of it goes there, and a later argument can still take the last register.
    const place = { stack: Math.ceil(stack / align) * align };
    stack = place.stack + words * WORD;
    return place;
  });
}
