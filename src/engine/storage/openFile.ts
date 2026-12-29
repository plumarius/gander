import { openDecoder } from "../../decoder/index.ts";
import type { Image } from "../../loaders/index.ts";
import type { Diagnostic } from "../../shared/index.ts";
import { analysisOf, type OpenImage, openImage, restoreAnalysis } from "../openImage.ts";
import { readAnalysis, writeAnalysis } from "./analysisFile.ts";
import { keyOfCorrections } from "../corrections/corrections.ts";
import { debugFile } from "./debugFile.ts";
import { EditFile } from "../edits/editFile.ts";
import { Edits } from "../edits/edits.ts";
import { editsOf, type Project, whyOutside } from "../project/project.ts";
import { learnedFolder, BASE, Shelf } from "../known/shelf.ts";
import { readLibc } from "../signatures/libc.ts";
import { readWindows } from "../signatures/windows.ts";
import { editsOutside, type Folders } from "./folders.ts";
import { hashOf } from "./hash.ts";
import { cacheKey, loadFile } from "./loadFile.ts";
import { readKnown, writeKnown } from "./knownFile.ts";
import { readAllDebugInfo } from "./splitDebugFiles.ts";
import { readTexts, writeTexts } from "./textsFile.ts";

/** The analysis of less code than this takes less than half a second, so it is not worth a file. */
const MIN_CODE = 2 ** 20;

/** A file with what the analysis finds in it, for the corrections of that moment. */
export interface Analysis {
  image: OpenImage;
  /** Keeps the analysis for the next time, when it ended. Gives the reason when it cannot. */
  saveAnalysis(): Promise<string | null>;
  /** The same for the texts in the code, when a search had to find them. */
  saveTexts(): Promise<string | null>;
}

/** A file that gander opened. */
export interface OpenFile extends Analysis {
  hash: string;
  diagnostics: readonly Diagnostic[];
  /** The same file for the corrections of now, because an analysis never changes. */
  openAgain(): Analysis;
}

/** Opens a file with its edits, and with the functions that are known without an analysis, or with all of them when an earlier one is saved. */
export async function openFile(path: string, folders: Folders, project: Project | null = null): Promise<OpenFile | { problem: string }> {
  const bytes = await Bun.file(path).bytes();
  const hashing = hashOf(bytes);
  const loaded = await loadFile(path, bytes);
  if (loaded.kind === "unsupported") return { problem: loaded.reason };
  const hash = await hashing;
  // An object file has other bytes after gander links it, and its hash does not say which.
  const saved = loaded.bytes === bytes ? { alone: debugFile(folders.cache, hash), whole: debugFile(folders.cache, `${hash}.split`) } : null;
  const debug = await readAllDebugInfo(path, loaded.image, loaded.bytes, saved);
  const decoder = await openDecoder();
  const outside = { edits: openEdits(path, hash, folders, project), libraryTypes: await readLibraryTypes(loaded.image, folders), shelves: openShelves(folders) };
  const key = await cacheKey(hash, loaded.pdb);
  const open = () => restoreSaved(openImage(decoder, loaded.image, debug, loaded.bytes, outside), outside.shelves, folders.cache, key);
  return { hash, diagnostics: [...loaded.image.diagnostics, ...debug.diagnostics], ...open(), openAgain: open };
}

/** Uses what the cache has for a file with its corrections. `hash`: also of its PDB. */
function restoreSaved(image: OpenImage, shelves: readonly Shelf[], cache: string, hash: string): Analysis {
  const corrections = keyOfCorrections(image.edits.corrections);
  const isLarge = image.code.size >= MIN_CODE;
  const analysis = isLarge ? readAnalysis(cache, hash, corrections) : null;
  if (analysis) restoreAnalysis(image, analysis);
  if (isLarge) image.codeTexts.restore(() => readTexts(cache, hash, corrections));
  if (isLarge) image.known.restore(() => readKnown(cache, hash, shelves, corrections));
  return {
    image,
    saveAnalysis: () => keep(async () => {
      const result = analysis || !isLarge ? null : analysisOf(image);
      if (result) await writeAnalysis(cache, hash, result, corrections);
      if (!isLarge) return;
      const known = image.known.all;
      if (image.known.isNew) await writeKnown(cache, hash, shelves, known, corrections);
    }),
    saveTexts: () => keep(async () => {
      if (isLarge && image.codeTexts.isNew) await writeTexts(cache, hash, image.codeTexts.all(), corrections);
    }),
  };
}

const readLibraryTypes = ({ platform }: Image, folders: Folders) => (platform.system === "windows" ? readWindows(async (bytes) => debugFile(folders.cache, await hashOf(bytes))) : readLibc());

/** The libraries that come with gander, and the ones that the user taught it. */
const openShelves = (folders: Folders) => [BASE, learnedFolder(folders)].flatMap((folder) => Shelf.open(folder) ?? []);

async function keep(write: () => Promise<void>): Promise<string | null> {
  try {
    await write();
    return null;
  } catch (error) {
    return `the analysis cannot be saved: ${(error as Error).message}`;
  }
}

/** The edits of a file, without opening it. */
export const readEdits = async (path: string, folders: Folders, project: Project | null = null) => openEdits(path, await hashOf(await Bun.file(path).bytes()), folders, project);

/** A project has the edits of its files. Another file has its own, which cannot change from a project. */
function openEdits(path: string, hash: string, folders: Folders, project: Project | null): Edits {
  if (project?.files.some((file) => file.hash === hash)) return new Edits(new EditFile(editsOf(project.folder), hash), project.folder);
  return new Edits(new EditFile(editsOutside(folders, hash), hash), null, project && whyOutside(project, path));
}
