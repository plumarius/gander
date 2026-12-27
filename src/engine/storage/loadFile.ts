import { readdir } from "node:fs/promises";
import { dirname, join, parse, win32 } from "node:path";
import { addPublicNames, loadImage, type Image, type LoadResult } from "../../loaders/index.ts";
import { hashOf } from "./hash.ts";
import { readRegularFile } from "./readRegularFile.ts";

/** `pdb`: the bytes of the PDB that gave names to the image. */
export type LoadedFile = LoadResult & { pdb: Uint8Array<ArrayBuffer> | null };

/** Loads a file, with the names of the PDB that is next to it. */
export async function loadFile(path: string, bytes: Uint8Array<ArrayBuffer>): Promise<LoadedFile> {
  const loaded = loadImage(bytes);
  if (loaded.kind === "unsupported" || loaded.image.details.format !== "pe" || loaded.image.details.pe.debugFile === null) return { ...loaded, pdb: null };
  const { image } = loaded;
  const name = win32.basename(loaded.image.details.pe.debugFile);
  let refused: Image | null = null;
  for await (const { file, bytes } of findPdbs(path, name)) {
    const named = await addPublicNames(image, file, bytes);
    if (named.symbols.length > image.symbols.length) return { ...loaded, image: named, pdb: bytes };
    refused ??= named;
  }
  if (refused) return { ...loaded, image: refused, pdb: null };
  return { ...loaded, image: { ...image, diagnostics: [...image.diagnostics, { part: name, problem: "it has the names of the functions, and it is not next to the file" }] }, pdb: null };
}

/** The file has the name that the linker gave to the PDB, and people also use the one of the program. Windows does not look at the case. */
async function* findPdbs(program: string, name: string): AsyncGenerator<{ file: string; bytes: Uint8Array<ArrayBuffer> }> {
  const folder = dirname(program);
  const files = await readdir(folder).catch(() => []); // a folder can let somebody read its files and not their names
  for (const wanted of new Set([name, `${parse(program).name}.pdb`].map((each) => each.toLowerCase()))) {
    for (const file of files.filter((file) => file.toLowerCase() === wanted)) {
      const bytes = await readRegularFile(join(folder, file));
      if (bytes) yield { file, bytes };
    }
  }
}

/** The name in the cache of a file with a hash. The names say where functions start, so what the cache has is for one PDB. */
export const cacheKey = async (hash: string, pdb: Uint8Array<ArrayBuffer> | null) => (pdb ? `${hash}.${(await hashOf(pdb)).slice(0, 16)}` : hash);
