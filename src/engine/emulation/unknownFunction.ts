import type { Import } from "../../loaders/index.ts";
import { address } from "../../shared/index.ts";
import { readInteger } from "../run/integers.ts";
import type { Emulation } from "./emulation.ts";
import { askedIndex, LIBC } from "./layout.ts";
import { ASKED_NAME, loadLibc, UNKNOWN_NAME } from "./ownLibc.ts";
import { readText } from "./programText.ts";
import type { EmulationStop } from "./stop.ts";

const MAX_NAME = 200;

/**
 * What stopped the program is a call to a function, when only our libc knows that: one that the program found by its name, or `by`, a function of the libc itself that
 * has no answer for what it got. null: it is neither.
 */
export async function findUnknown({ stop, files, target }: Emulation, by: Import | undefined): Promise<EmulationStop | null> {
  if (stop.kind === "import" && stop.import.name === UNKNOWN_NAME) return by ? { kind: "import", import: by, how: "call" } : null;
  const index = stop.kind === "badAccess" && stop.how === "execute" ? askedIndex(stop.address) : null;
  const names = index === null ? undefined : (await loadLibc(files[0]!.open.image)).data.get(ASKED_NAME);
  if (!names) return null;
  const at = LIBC + names.address + BigInt(index!) * 16n;
  const [name, library] = await Promise.all([at, at + 8n].map(async (at) => readText(target, await readInteger(target, address(at)), MAX_NAME)));
  return name && library ? { kind: "import", import: { name, sourceName: name, kind: "function", optional: false, from: { kind: "library", library }, slots: [] }, how: "call" } : null;
}
