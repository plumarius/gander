import type { Address } from "../../shared/index.ts";
import { blockText, countText } from "../run/blockText.ts";
import type { Emulation } from "./emulation.ts";
import { argumentIndex } from "./layout.ts";

/** Where an address is for the memory that it should be in: `right after the 5 bytes that malloc gave`. null: it is not near any. */
export async function boundsText(emulation: Emulation, at: Address): Promise<string | null> {
  const given = emulation.memory.find(({ index }) => index === argumentIndex(at));
  if (given) return `and ${given.name(`argument ${given.argument + 1}`)} has ${countText(BigInt(given.bytes.length))}`;
  const block = await emulation.target.emulator.blockAt(at);
  return block && blockText(block, at);
}
