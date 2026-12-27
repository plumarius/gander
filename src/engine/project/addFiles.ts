import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Diagnostic } from "../../shared/index.ts";
import { EditFile } from "../edits/editFile.ts";
import { editsOutside, type Folders } from "../storage/folders.ts";
import { hashOf } from "../storage/hash.ts";
import { loadFile } from "../storage/loadFile.ts";
import { keepVersion } from "./keptVersions.ts";
import { pathFrom } from "./pathFrom.ts";
import { changeProject, editsOf, type Project, type ProjectFile, type ProjectOptions, realPath } from "./project.ts";

/** `newVersion`: the file changed. `newPath`: the project knew the file at another path, where it is not any more or that is not the copy inside. */
export type AddedAs = "added" | "newVersion" | "newPath" | "alreadyThere";

/** `edits`: how many it has in the project now. `copied`: how many of them come from outside of it. */
export interface AddedFile { path: string; as: AddedAs; edits: number; copied: number }

/**
 * Adds files and options to a project. What gander cannot read is left out, and `diagnostics` says why. The edits that a file had
 * outside are copied, when the project has none about it. `copy`: puts the files inside.
 * The project also keeps each version, small, for `updateFile`.
 */
export async function addFiles({ folder }: Project, paths: readonly string[], options: ProjectOptions, copy: boolean, folders: Folders): Promise<{ project: Project; added: readonly AddedFile[]; diagnostics: readonly Diagnostic[] } | { problem: string }> {
  const diagnostics: Diagnostic[] = [];
  const found: { given: string; path: string; hash: string; copied: number }[] = [];
  for (const given of paths) { // one at a time, because each can have gigabytes
    const read = await readFile(folder, given).catch((error: Error) => ({ problem: error.message }));
    const path = "problem" in read ? read : copy ? await copyInside(folder, given, read.hash) : realPath(given);
    if ("problem" in read || typeof path === "object") {
      diagnostics.push({ part: given, problem: ("problem" in read ? read : path as { problem: string }).problem });
      continue;
    }
    found.push({ given: realPath(given), path, hash: read.hash, copied: copyEdits(folder, read.hash, folders) });
  }
  const states = new Map<string, AddedAs>();
  const changed = changeProject(folder, (project) => {
    const files = [...project.files];
    for (const { given, path, hash } of found) states.set(path, addFile(files, given, path, hash));
    const together = (name: keyof ProjectOptions) => [...new Set([...project[name], ...options[name]])];
    return { ...project, files, libraries: together("libraries"), headers: together("headers"), macros: together("macros") };
  });
  if ("problem" in changed) return changed;
  const counts = new EditFile(editsOf(folder), "").counts();
  return { project: changed, diagnostics, added: found.map(({ path, hash, copied }) => ({ path, as: states.get(path)!, edits: counts.get(hash) ?? 0, copied })) };
}

/** `given`: where the file was before the project had a copy. */
function addFile(files: ProjectFile[], given: string, path: string, hash: string): AddedAs {
  const same = files.findIndex((file) => file.path === path);
  if (same >= 0) {
    const before = files[same]!;
    if (before.hash === hash) return "alreadyThere";
    files[same] = { path, hash, earlier: [...before.earlier.filter((each) => each !== hash), before.hash] };
    return "newVersion";
  }
  const moved = files.findIndex((file) => file.hash === hash && (file.path === given || !existsSync(file.path)));
  if (moved >= 0) {
    files[moved] = { ...files[moved]!, path };
    return "newPath";
  }
  files.push({ path, hash, earlier: [] });
  return "added";
}

async function readFile(folder: string, path: string): Promise<{ hash: string } | { problem: string }> {
  const bytes = await Bun.file(path).bytes();
  const loaded = await loadFile(path, bytes);
  if (loaded.kind === "unsupported") return { problem: loaded.reason };
  const hash = await hashOf(bytes);
  await keepVersion(folder, hash, bytes, loaded.pdb);
  return { hash };
}

/** A file that is inside already stays where it is. */
async function copyInside(folder: string, given: string, hash: string): Promise<string | { problem: string }> {
  const from = realPath(given);
  if (pathFrom(folder, from) !== from) return from;
  const path = join(folder, "files", basename(from));
  if (existsSync(path)) return (await hashOf(await Bun.file(path).bytes())) === hash ? path : { problem: `there is another ${path}` };
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, Bun.file(from));
  return path;
}

/** Gives how many edits it copied. */
function copyEdits(folder: string, hash: string, folders: Folders): number {
  const inside = new EditFile(editsOf(folder), hash);
  return inside.write(() => {
    if (inside.all().length > 0) return 0;
    inside.copyFrom(new EditFile(editsOutside(folders, hash), hash));
    return inside.counts().get(hash) ?? 0;
  });
}
