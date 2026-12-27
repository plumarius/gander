import { existsSync } from "node:fs";
import { mkdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { addPublicNames, loadImage, readDebugInfo } from "../../loaders/index.ts";
import { keyOfCorrections } from "../corrections/corrections.ts";
import { EditFile } from "../edits/editFile.ts";
import { Edits } from "../edits/edits.ts";
import { type OpenImage, openImage, restoreAnalysis } from "../openImage.ts";
import { readAnalysis } from "../storage/analysisFile.ts";
import type { Folders } from "../storage/folders.ts";
import { cacheKey } from "../storage/loadFile.ts";
import { editsOf } from "./project.ts";

/** A program that is built again takes the place of the old one, so the project keeps what `gander project update` compares. */
const pathOf = (folder: string, hash: string) => join(folder, "versions", `${hash}.zst`);
const pathOfPdb = (folder: string, hash: string) => join(folder, "versions", `${hash}.pdb.zst`);

/** Keeps a file, without its debug information, which can be most of it, and the PDB that has its names. It changes `bytes`. */
export async function keepVersion(folder: string, hash: string, bytes: Uint8Array<ArrayBuffer>, pdb: Uint8Array<ArrayBuffer> | null): Promise<void> {
  if (pdb) await write(pathOfPdb(folder, hash), pdb);
  const path = pathOf(folder, hash);
  if (existsSync(path)) return;
  const loaded = loadImage(bytes);
  // gander links an object file, and then the sections are not where the file has them.
  if (loaded.kind !== "unsupported" && loaded.bytes === bytes) for (const { offset, size } of loaded.image.debugSections) bytes.fill(0, Number(offset), Number(offset + size));
  await write(path, bytes);
}

async function write(path: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
  if (existsSync(path)) return;
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}`; // another gander can read it, and a link would go out of the project
  await Bun.write(temporary, await Bun.zstdCompress(bytes));
  await rename(temporary, path);
}

/** null: it is not there, or it is damaged, because the project can come from another person. */
const read = async (path: string) => (existsSync(path) ? Bun.zstdDecompress(await Bun.file(path).bytes()).then((bytes) => new Uint8Array(bytes), () => null) : null);

/** Opens a version with its edits and all its functions. `isCorrected`: the analysis uses the corrections. null: the project has no copy that gander can read. */
export async function openVersion(folder: string, hash: string, { cache }: Folders, isCorrected = true): Promise<OpenImage | null> {
  const bytes = await read(pathOf(folder, hash));
  const loaded = bytes && loadImage(bytes);
  if (!loaded || loaded.kind === "unsupported") return null;
  const pdb = await read(pathOfPdb(folder, hash));
  const image = { ...(pdb ? await addPublicNames(loaded.image, "PDB", pdb) : loaded.image), debugSections: [] };
  const open = openImage(await openDecoder(), image, await readDebugInfo(image, loaded.bytes), loaded.bytes, isCorrected ? { edits: new Edits(new EditFile(editsOf(folder), hash)) } : {});
  const analysis = readAnalysis(cache, await cacheKey(hash, pdb), keyOfCorrections(open.edits.corrections));
  if (analysis) restoreAnalysis(open, analysis);
  for (const _ of open.functions.discover());
  return open;
}
