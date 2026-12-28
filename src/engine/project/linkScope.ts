import { basename } from "node:path";
import type { Image, Import, Module } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import { Exports, followForwarders } from "./exports.ts";
import { LibraryFiles, LibraryReader } from "./libraryFiles.ts";

/** An address in one of the files of a project. */
export interface Location { path: string; address: Address }

/** The same text for the same place. */
export const keyOf = ({ path, address }: Location) => `${path} ${address}`;

/** Where an import goes. */
export type ImportLink =
  | { kind: "linked"; target: Location }
  /** A library has it, but not at an address: it is a thread variable. */
  | { kind: "noAddress"; path: string }
  /** It can be in any of these, and there is no file for them. */
  | { kind: "libraryNotFound"; libraries: readonly string[] }
  /** Many different files have the name of the library. The user has to choose one. */
  | { kind: "ambiguous"; library: string; candidates: readonly string[] }
  /** All the libraries are there, and none has it. */
  | { kind: "exportNotFound" };

/** The file of a library that a crash log names. */
export type ModuleLink =
  | { kind: "found"; path: string }
  /** The file has the name, and another build ID, so its addresses are not those of the log. */
  | { kind: "otherVersion"; path: string }
  | Extract<ImportLink, { kind: "libraryNotFound" | "ambiguous" }>;

export type Library =
  | { kind: "found"; name: string; path: string; buildId: string | null; exports: Exports }
  | { kind: "notFound"; name: string }
  | { kind: "ambiguous"; name: string; candidates: readonly string[] };

/** A program and the libraries that the system loads with it, in the order in which it looks for a name. */
export class LinkScope {
  private constructor(readonly libraries: readonly Library[], private readonly files: LibraryFiles) {}

  /** `places`: the files and folders where the libraries can be. `reader`: the same one for several programs reads each library once. */
  static async open(program: string, places: readonly string[], reader = new LibraryReader()): Promise<LinkScope | { problem: string }> {
    const read = await reader.read(program);
    if ("problem" in read) return read;
    const files = await LibraryFiles.open(program, read.image.platform, places, reader);
    if ("problem" in files) return files;
    const { ownName, buildId } = read.image;
    const exports = new Exports(read.image);
    const libraries: Library[] = [{ kind: "found", name: ownName ?? "", path: program, buildId, exports }];
    const waiting: { image: Image; exports: Exports }[] = [{ image: read.image, exports }];
    for (const { image, exports } of waiting) { // each library that is found adds itself at the end
      for (const name of [...image.libraries, ...exports.others]) {
        if (libraries.some((library) => files.isSame(library.name, name))) continue;
        const [library, ...others] = await files.find(name);
        if (!library) {
          if (image.libraries.includes(name)) libraries.push({ kind: "notFound", name });
        } else if (others.length > 0) {
          libraries.push({ kind: "ambiguous", name, candidates: [library, ...others].map(({ path }) => path) });
        } else {
          const next = { image: library.image, exports: new Exports(library.image) };
          libraries.push({ kind: "found", name, path: library.path, buildId: library.image.buildId, exports: next.exports });
          waiting.push(next);
        }
      }
    }
    return new LinkScope(libraries, files);
  }

  /** Where the program itself has what an import of another file asks for. null: it does not have it, or not at an address. */
  exportAddress(imported: Import): Address | null {
    const [program] = this.libraries;
    if (program?.kind !== "found") return null;
    const { from } = imported;
    // Windows looks for the name of the file, and the one inside can be another.
    if (from.kind === "library" && ![program.name, basename(program.path)].some((name) => this.files.isSame(name, from.library))) return null;
    return program.exports.find(imported)?.address ?? null;
  }

  /** The first library that has the import gives it, whatever library the file names for its version. */
  link(imported: Import): ImportLink {
    if (imported.from.kind === "library") return this.linkIn(imported.from.library, imported);
    for (const library of this.libraries) {
      const found = library.kind === "found" ? library.exports.find(imported) : undefined;
      if (library.kind !== "found" || !found) continue;
      return found.address === null ? { kind: "noAddress", path: library.path } : { kind: "linked", target: { path: library.path, address: found.address } };
    }
    const { from } = imported;
    const unknown = this.libraries.filter(({ kind }) => kind !== "found");
    const named = from.kind === "named" ? unknown.filter(({ name }) => name === from.library) : [];
    const possible = named.length > 0 ? named : unknown;
    const ambiguous = possible.find((library) => library.kind === "ambiguous");
    if (ambiguous) return { kind: "ambiguous", library: ambiguous.name, candidates: ambiguous.candidates };
    return possible.length > 0 ? { kind: "libraryNotFound", libraries: possible.map(({ name }) => name) } : { kind: "exportNotFound" };
  }

  /** Only this library can give it, or the one that it names instead. */
  private linkIn(name: string, imported: Import): ImportLink {
    const find = (name: string) => this.libraries.find((each) => this.files.isSame(each.name, name));
    const real = followForwarders(name, imported.name, (name) => {
      const library = find(name);
      return library?.kind === "found" ? library.exports : undefined;
    });
    const library = find(real.library);
    if (!library || library.kind === "notFound") return { kind: "libraryNotFound", libraries: [real.library] };
    if (library.kind === "ambiguous") return { kind: "ambiguous", library: library.name, candidates: library.candidates };
    const address = library.exports.find({ ...imported, name: real.name })?.address;
    return address ? { kind: "linked", target: { path: library.path, address } } : { kind: "exportNotFound" };
  }

  /** Finds a file of a crash log. It can be one that the program does not name, because it opened it while it ran. */
  async findModule({ path, buildId }: Module): Promise<ModuleLink> {
    const name = basename(path);
    // The system writes the last name of a file, such as liblzma.so.5.4.5, and the program asks for liblzma.so.5.
    const isIt = (library: Library & { kind: "found" }) => (buildId !== null && library.buildId === buildId) || [library.name, basename(library.path)].includes(name);
    const known = this.libraries.flatMap((library) => (library.kind === "found" && isIt(library) ? [library] : []));
    const files = known.length > 0 ? known : (await this.files.find(name)).map((file) => ({ path: file.path, buildId: file.image.buildId }));
    const [first, ...others] = files.filter((file) => buildId === null || file.buildId === null || file.buildId === buildId);
    if (first) return others.length > 0 ? { kind: "ambiguous", library: name, candidates: [first, ...others].map((file) => file.path) } : { kind: "found", path: first.path };
    return files[0] ? { kind: "otherVersion", path: files[0].path } : { kind: "libraryNotFound", libraries: [name] };
  }
}
