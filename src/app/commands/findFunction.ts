import { type DiscoveredFunction, nearNames, type OpenImage } from "../../engine/index.ts";
import type { Problem } from "./command.ts";
import { manyText } from "./manyText.ts";

/** The function that text from the user means: a name, or an address inside it. */
export function findFunctionByText({ names, functions, memory }: OpenImage, text: string): DiscoveredFunction | Problem {
  const found = names.find(text).flatMap((address) => functions.startOf(address) ?? []);
  if (found.length > 1) return { problem: manyText(names, text, found) };
  if (found.length > 0) return functions.at(found[0]!)!;
  const imported = names.find(text).map((at) => functions.importInSlot(at)).find((found) => found);
  if (imported) return { problem: `${text} is an import${imported.from.kind === "named" ? ` of ${imported.from.library}` : ""}, so its code is in another file. The command imports shows more` };
  const isThere = names.find(text).some((at) => memory.mappingOf(at));
  return { problem: isThere ? `no function has ${text}. The command code shows the instructions at any address` : `there is no function ${text}. ${nearNames(names, text)}` };
}
