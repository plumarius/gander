import { existsSync } from "node:fs";
import { mkdir, rename } from "node:fs/promises";
import { basename, join } from "node:path";
import type { CoreModule } from "../../loaders/index.ts";
import { hashOf } from "../storage/hash.ts";

/** The libraries that came from the computers of other processes. The next process with the same ones does not have to get them again. */
export class LibraryStore {
  /** Without a build ID, only this process knows that a file is the right one. */
  private readonly kept = new Map<string, string>();

  constructor(private readonly folder: string) {}

  /** The file of a module. null: it never came. */
  find({ path, buildId }: Pick<CoreModule, "path" | "buildId">): string | null {
    if (buildId === null) return this.kept.get(path) ?? null;
    const file = join(this.folder, buildId, basename(path));
    return existsSync(file) ? file : null;
  }

  async keep({ path, buildId }: Pick<CoreModule, "path" | "buildId">, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
    const folder = join(this.folder, buildId ?? (await hashOf(bytes)));
    const file = join(folder, basename(path));
    await mkdir(folder, { recursive: true });
    const part = `${file}.${crypto.randomUUID()}`; // another run must not see half of it, and it can write the same one now
    await Bun.write(part, bytes);
    await rename(part, file);
    this.kept.set(path, file);
    return file;
  }
}
