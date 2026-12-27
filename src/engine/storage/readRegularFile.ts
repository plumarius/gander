import { stat } from "node:fs/promises";

/** null: it is not there, or it is something else, such as a device. */
export async function readRegularFile(path: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const found = await stat(path).catch(() => null);
  return found?.isFile() ? Bun.file(path).bytes().catch(() => null) : null;
}
