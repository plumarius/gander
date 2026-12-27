/** The cases of the benchmark, and the files that an agent gets for each one. */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import list from "./cases.json";

export interface Case {
  readonly name: string;
  /** From 1, easy, to 5. */
  readonly level: number;
  readonly source: string;
  readonly about: string;
  readonly question: string;
  /** What its programs run on. Linux when it is not here. */
  readonly system?: "linux" | "windows";
  readonly files: readonly { readonly name: string; readonly url: string; readonly sha256: string }[];
  /** The folder that cases/build.sh makes for it. Its answer is checked by running it. */
  readonly built?: string;
  /** The SHA-256 of the answer, so that nobody reads the answer here. */
  readonly flag?: string;
}

export const CASES: readonly Case[] = list as readonly Case[];
export const CACHE = join(homedir(), ".cache/gander/benchmark");
/** What cases/build.sh wrote, copied from Linux. */
export const BUILT = join(CACHE, "built");

export function findCase(name: string): Case {
  const found = CASES.find((one) => one.name === name);
  if (!found) throw new Error(`no case ${name}. There are ${CASES.map((one) => one.name).join(", ")}`);
  return found;
}

export async function copyFiles(one: Case, folder: string): Promise<void> {
  mkdirSync(CACHE, { recursive: true });
  for (const { name, url, sha256 } of one.files) {
    const kept = join(CACHE, sha256);
    if (!existsSync(kept)) {
      const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
      const got = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
      if (got !== sha256) throw new Error(`${url} has the hash ${got}`);
      writeFileSync(kept, bytes);
    }
    writeFileSync(join(folder, name), readFileSync(kept), { mode: name === "program" ? 0o755 : 0o644 });
  }
  if (one.built) for (const name of readdirSync(join(BUILT, one.built))) cpSync(join(BUILT, one.built, name), join(folder, name), { recursive: true });
}
