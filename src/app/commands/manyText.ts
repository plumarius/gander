import type { OpenImage } from "../../engine/index.ts";
import { type Address, hex } from "../../shared/index.ts";

/** Functions of C++ with other parameters have the same name in the source, and the one in the file says which is which. It works as a name too. */
export function manyText(names: OpenImage["names"], text: string, found: readonly Address[]): string {
  const encoded = new Map([...names.encoded()].flatMap(([name, addresses]) => addresses.map((at) => [at, name] as const)));
  return `${text} can be ${found.map((at) => `${hex(at)}${encoded.has(at) ? ` ${encoded.get(at)}` : ""}`).join(", ")}`;
}
