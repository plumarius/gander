import { existsSync } from "node:fs";
import type { Import } from "../../loaders/index.ts";
import type { Address, Diagnostic } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";
import { locate } from "../session/place.ts";
import type { Folders } from "../storage/folders.ts";
import { findUses, type Use } from "../uses/findUses.ts";
import type { ImportLink, Location } from "./linkScope.ts";
import { libraryPlaces, NOT_THERE, type Project } from "./project.ts";
import { type LinkedImport, ProjectReader } from "./projectReader.ts";

/** The uses of one thing in a file. `at`: where that file has it, such as the slot of an import. `target`: where the thing is, or why gander does not know. */
export interface FileUses { path: string; image: OpenImage; at: Address; target: ImportLink; uses: readonly Use[] }

export interface ProjectUses {
  /** How many things have the name, in all the files. */
  found: number;
  diagnostics: readonly Diagnostic[];
}

type Take = (uses: FileUses) => void;

const keyOf = ({ path, address }: Location) => `${address} ${path}`;

const usesAt = (image: OpenImage, at: Address) => {
  const place = locate(image, at);
  return place ? findUses(image, place) : [];
};

/**
 * Finds what uses the functions and the data with a name, in some files of a project. When the user gave the name to a function of a
 * library, the programs that import it by another one use it too. `take` gets the uses of one file at a time, because a file can
 * need gigabytes.
 */
export async function findProjectUses(project: Project, paths: readonly string[], name: string, folders: Folders, take: Take): Promise<ProjectUses> {
  const reader = new ProjectReader(project, folders);
  const defined = new Set<string>();
  for (const path of libraryPlaces({ ...project, libraries: [] })) {
    const file = await reader.open(path);
    if (!file) continue;
    const { names, functions, memory, image } = file.image;
    if (image.imports.length === 0) for (const _ of functions.discover()); // a static program has the functions of its libraries without a name
    const own = names.find(name).filter((at) => memory.mappingOf(at) && !functions.importAt(at) && !functions.importInSlot(at)).map((address) => ({ path, address }));
    for (const target of own) defined.add(keyOf(target));
    if (own.length === 0 || !paths.includes(path)) continue;
    await reader.analyze(file);
    for (const target of own) take({ path, image: file.image, at: target.address, target: { kind: "linked", target }, uses: usesAt(file.image, target.address) });
  }
  const isWanted = (imported: Import, link: ImportLink) => imported.name === name || imported.sourceName === name || (link.kind === "linked" && defined.has(keyOf(link.target)));
  const imports = await takeImports(reader, paths, ({ imported, links }) => links.filter((link) => isWanted(imported, link)), take);
  return { found: defined.size + imports, diagnostics: reader.diagnostics };
}

/**
 * Finds what uses the thing at an address, in all the files of a project. An import is the thing of the library that it goes to, so two
 * versions of a function with one name are not mixed. `take`: as in `findProjectUses`.
 */
export async function findLocationUses(project: Project, { path, address }: Location, folders: Folders, take: Take): Promise<readonly Diagnostic[]> {
  const reader = new ProjectReader(project, folders);
  for (const each of project.files) if (!existsSync(each.path)) reader.diagnostics.push({ part: each.path, problem: NOT_THERE });
  const file = await reader.open(path);
  if (!file) return reader.diagnostics;
  await reader.analyze(file);
  const { functions } = file.image;
  const asked = functions.importInSlot(address) ?? functions.importAt(address);
  const targets = asked ? (await reader.linksOf(path, asked)).flatMap((link) => (link.kind === "linked" ? [link.target] : [])) : [{ path, address }];
  const paths = libraryPlaces({ ...project, libraries: [] });
  for (const target of targets) {
    if (!paths.includes(target.path)) continue; // such as the libc of the system
    const own = target.path === path ? file : await reader.open(target.path);
    if (!own) continue;
    await reader.analyze(own);
    take({ path: target.path, image: own.image, at: target.address, target: { kind: "linked", target }, uses: usesAt(own.image, target.address) });
  }
  const keys = new Set(targets.map(keyOf));
  const scopes = await reader.scopes();
  /** Without its library, an import can still be the thing when that one has its name and its version. */
  const canBe = (imported: Import) => (targets.length === 0 ? imported.name === asked!.name && (imported.from.kind !== "library" || asked!.from.kind !== "library" || imported.from.library.toLowerCase() === asked!.from.library.toLowerCase())
    : targets.some((target) => scopes.get(target.path)?.exportAddress(imported) === target.address));
  await takeImports(reader, paths, ({ imported, links }) => {
    const linked = links.find((link) => link.kind === "linked" && keys.has(keyOf(link.target)));
    const unknown = links.find(({ kind }) => kind === "libraryNotFound" || kind === "ambiguous" || (kind === "exportNotFound" && targets.length === 0));
    return linked ? [linked] : unknown && canBe(imported) ? [unknown] : [];
  }, take);
  return reader.diagnostics;
}

/** Gives the uses of the imports that `choose` has a link for. Says how many links there were. */
async function takeImports(reader: ProjectReader, paths: readonly string[], choose: (imported: LinkedImport) => readonly ImportLink[], take: Take): Promise<number> {
  let count = 0;
  for (const path of paths) {
    const wanted = (await reader.importsOf(path)).flatMap((each) => choose(each).map((link) => ({ imported: each.imported, link })));
    count += wanted.length;
    const file = wanted.length > 0 ? await reader.open(path) : null;
    if (!file) continue;
    await reader.analyze(file);
    for (const { imported, link } of wanted) {
      const [at] = imported.slots.length > 0 ? imported.slots : file.image.names.find(imported.name);
      if (at !== undefined) take({ path, image: file.image, at, target: link, uses: usesAt(file.image, at) });
    }
  }
  return count;
}
