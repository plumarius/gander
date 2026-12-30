import type { ProgramStop } from "../../engine/index.ts";

/** Writes the memory that has a file. `files`: all that the user asked for, because a program that ended has no memory. */
export async function saveMemory(stop: ProgramStop, files: readonly string[]): Promise<void> {
  for (const answer of stop.memory) if (answer.file !== null && answer.bytes !== null) {
    try {
      await Bun.write(answer.file, answer.bytes);
    } catch (error) {
      answer.problem = `gander cannot write ${answer.file}: ${(error as Error).message}`;
    }
  }
  for (const file of files) if (!stop.memory.some((answer) => answer.file === file)) stop.notes.push(`there was no memory to read at this stop, so gander did not write ${file}`);
}
