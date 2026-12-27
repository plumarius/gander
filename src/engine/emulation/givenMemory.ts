import { type Address, address } from "../../shared/index.ts";
import { integerBytes } from "../run/integers.ts";
import type { Argument, FuzzArgument } from "./argument.ts";
import { ARGUMENTS, ARGUMENT_SPACING } from "./layout.ts";

/** Memory that the user gave as an argument, or that a struct of the user has the address of. `name`: what it is, after the name of `argument`. */
export interface GivenMemory { index: number; at: Address; bytes: Uint8Array; argument: number; name: (argument: string) => string }

/** The first page is free, so going before the memory stops the program too. */
export const placeOf = (index: number): Address => address(ARGUMENTS + BigInt(index) * ARGUMENT_SPACING + 0x1000n);

/** Gives an address to the memory of each argument, and after them to what their structs point to. `toProgram`: where the program has something of the file. */
export function placeMemory(given: readonly FuzzArgument[], toProgram: (at: Address) => Address): GivenMemory[] {
  const memory: GivenMemory[] = [];
  let next = given.length;
  const place = (argument: Extract<Argument, { kind: "memory" }>, index: number, of: Pick<GivenMemory, "argument" | "name">) => {
    const bytes = Uint8Array.from(argument.bytes);
    memory.push({ ...of, index, at: placeOf(index), bytes });
    for (const { offset, argument: part } of argument.parts ?? []) {
      if (part.kind === "address") bytes.set(integerBytes(toProgram(part.at)), offset);
      if (part.kind !== "memory") continue;
      const inside = next++;
      bytes.set(integerBytes(placeOf(inside)), offset);
      place(part, inside, { argument: of.argument, name: (name) => `*(${of.name(name)}+0x${offset.toString(16)})` });
    }
  };
  given.forEach((argument, index) => { if (argument.kind === "memory") place(argument, index, { argument: index, name: (name) => name }); });
  return memory;
}
