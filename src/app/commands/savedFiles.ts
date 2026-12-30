import type { Problem } from "./command.ts";

/** Reads `/tmp/out=out.bin` of `--get`: a file of the program, and the one to write here. */
export function parseWanted(texts: readonly string[]): ReadonlyMap<string, string> | Problem {
  const wanted = new Map<string, string>();
  for (const text of texts) {
    const [, from, to] = /^([^=\n]+)=(.+)$/s.exec(text) ?? [];
    if (from === undefined || to === undefined) return { problem: `${text} is not a file of the program and a file to write, such as /tmp/out=out.bin` };
    wanted.set(from, to);
  }
  return wanted;
}

/** Writes the files that the user wants, and says it. `read`: what a file of the program has. */
export async function saveFiles(wanted: ReadonlyMap<string, string>, read: (path: string) => Promise<Uint8Array | null>): Promise<string[]> {
  const notes: string[] = [];
  for (const [from, to] of wanted) {
    const bytes = await read(from);
    notes.push(bytes === null ? `the program left no file ${from}, so gander did not write ${to}` : await orProblem(to, async () => {
      await Bun.write(to, bytes);
      return `${to} has the ${bytes.length} bytes of ${from}`;
    }));
  }
  return notes;
}

/** The rest of the answer is still good when gander cannot write a file. */
export async function orProblem(file: string, write: () => Promise<string>): Promise<string> {
  try {
    return await write();
  } catch (error) {
    return `gander cannot write ${file}: ${(error as Error).message}`;
  }
}
