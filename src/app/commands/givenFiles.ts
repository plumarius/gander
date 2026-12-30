import { realpath, stat } from "node:fs/promises";
import type { Problem } from "./command.ts";

const statOf = (path: string) => stat(path).catch(() => null);

/** Why a program cannot get a file as its input. null: it can. It can also be /dev/null, or what `<(...)` of a shell gives. */
export async function whyNotGiven(file: string): Promise<string | null> {
  const found = await statOf(file);
  if (found === null) return `there is no file ${file}`;
  if (found.isDirectory()) return `${file} is a folder, and the program needs a file`;
  // gander copies the input before the program starts, and /dev/zero never ends.
  return found.isCharacterDevice() && await realpath(file) !== "/dev/null" ? `${file} is a device that can have no end. Write what the program needs to a file` : null;
}

/** Reads `notes.txt=./notes.txt` of `--file`: the path that the program opens, and the file with what it finds there. */
export async function readGiven(text: string): Promise<{ path: string; bytes: Uint8Array } | Problem> {
  const [, path, file] = /^([^=\n]+)=(.+)$/s.exec(text) ?? [];
  if (path === undefined || file === undefined) return { problem: `${text} is not a name that the function opens and a file, such as notes.txt=./notes.txt` };
  const wrong = await whyNotGiven(file);
  if (wrong !== null) return { problem: wrong };
  try {
    return { path, bytes: await Bun.file(file).bytes() };
  } catch {
    return { problem: `gander cannot read the file ${file}` };
  }
}

/** Only the user gives folders for the libraries. The other places are the files of the project. */
export async function hasFolder(places: readonly string[]): Promise<boolean> {
  return (await Promise.all(places.map(statOf))).some((found) => found?.isDirectory());
}
