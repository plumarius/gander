import type { FileNames, OpenImage } from "../../engine/index.ts";
import { findAddress } from "./findAddress.ts";

/** What `--at`, `--if` and `--read` can say about the open file. */
export const fileNames = (opened: OpenImage): FileNames => ({
  find: (name) => findAddress(opened, name),
  sizeAt: (at) => {
    const variable = opened.variables.at(at);
    return variable?.address === at ? variable.size : opened.names.sizeAt(at);
  },
  has: (at) => opened.memory.mappingOf(at) !== null,
});
