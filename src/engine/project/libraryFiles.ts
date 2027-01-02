import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { type Image, loadImage, type Platform } from "../../loaders/index.ts";
import { resolveInside } from "./resolveInside.ts";

export interface LibraryFile { path: string; image: Image }

/** `content`: the same for copies of one file. */
type ReadFile = { image: Image; content: string } | { problem: string };

/** Reads files, and remembers them for the next program that uses the same libraries. */
export class LibraryReader {
  private readonly known = new Map<string, Promise<ReadFile>>();

  read(path: string): Promise<ReadFile> {
    const known = this.known.get(path);
    if (known) return known;
    const reading = this.load(path);
    this.known.set(path, reading);
    return reading;
  }

  private async load(path: string): Promise<ReadFile> {
    const bytes = await Bun.file(path).bytes();
    const loaded = loadImage(bytes);
    return loaded.kind === "unsupported" ? { problem: loaded.reason } : { image: loaded.image, content: String(Bun.hash(bytes)) };
  }
}

/** Every file in a folder, by its name in lowercase. */
interface FolderIndex { root: string; byName: ReadonlyMap<string, readonly string[]> }

/** Two names of a library with the same key are one file. A program can ask for `./libfoo.so`, when it was linked so and the library has no name inside. Windows does not look at the case. */
export const fileKey = (system: Platform["system"], name: string) => (system === "windows" ? name.toLowerCase() : basename(name));

/** Finds the files of libraries, only where the user says. It never looks in the folders of this computer by itself. */
export class LibraryFiles {
  private constructor(private readonly system: Platform["system"], private readonly reader: LibraryReader, private readonly chosen: readonly LibraryFile[], private readonly folders: readonly FolderIndex[]) {}

  /** `places`: files, and folders to search with all that is in them. The folder of the program is searched too, but not the ones in it. */
  static async open(program: string, { system }: Platform, places: readonly string[], reader: LibraryReader): Promise<LibraryFiles | { problem: string }> {
    const chosen: LibraryFile[] = [];
    const folders = [indexFolder(dirname(program), false)];
    for (const place of places) {
      const found = await stat(place).catch(() => null);
      if (!found) return { problem: `there is no file or folder ${place}` };
      if (found.isDirectory()) {
        folders.push(indexFolder(place, true));
        continue;
      }
      const read = await reader.read(place);
      if ("problem" in read) return { problem: `${place}: ${read.problem}` };
      chosen.push({ path: place, image: read.image });
    }
    return new LibraryFiles(system, reader, chosen, await Promise.all(folders));
  }

  isSame(one: string, other: string): boolean {
    return fileKey(this.system, one) === fileKey(this.system, other);
  }

  /** The files that can be a library of this system. A file that the user chose goes before those in the folders. */
  async find(name: string): Promise<readonly LibraryFile[]> {
    const chosen = this.chosen.filter(({ path, image }) => image.platform.system === this.system && (this.isSame(basename(path), name) || (image.ownName !== null && this.isSame(image.ownName, name))));
    if (chosen.length > 0) return chosen;
    const paths = await Promise.all(this.folders.flatMap(({ root, byName }) => (byName.get(basename(name).toLowerCase()) ?? []).filter((path) => this.isSame(basename(path), name)).map((path) => resolveInside(root, path))));
    const found = new Map<string, LibraryFile>();
    for (const path of new Set(paths)) {
      if (path === null || !(await stat(path)).isFile()) continue;
      const read = await this.reader.read(path);
      if (!("problem" in read) && read.image.platform.system === this.system && !found.has(read.content)) found.set(read.content, { path, image: read.image });
    }
    return [...found.values()];
  }
}

async function indexFolder(root: string, recursive: boolean): Promise<FolderIndex> {
  const byName = new Map<string, string[]>();
  // Not the `recursive` of readdir: it follows links, and fails when they go in a circle.
  const addFolder = async (folder: string): Promise<void> => {
    const entries = await readdir(join(root, folder), { withFileTypes: true }).catch(() => []); // a folder of root cannot be read
    const inner: Promise<void>[] = [];
    for (const entry of entries) {
      const path = join(folder, entry.name);
      const name = entry.name.toLowerCase();
      const known = byName.get(name);
      if (entry.isDirectory()) inner.push(...(recursive ? [addFolder(path)] : []));
      else if (known) known.push(path);
      else byName.set(name, [path]);
    }
    await Promise.all(inner);
  };
  await addFolder("");
  return { root, byName };
}
