import { basename } from "node:path";
import type { Import } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import { nearNames } from "../nearNames.ts";
import type { OpenImage } from "../openImage.ts";
import { type Library, LinkScope } from "../project/linkScope.ts";
import type { ProgramFile } from "./emulatedFile.ts";

/** The libc of the system with its parts, and what loads a program. gander has its own libc, because this one needs the start that only the system gives it. A program can have its own `libutil.so`, without a number. */
const OF_SYSTEM = /^(ld(64|-[^/]*)?\.so(\.\d+)?|libc\.musl-.*|lib(c|m|dl)\.so(\.\d+)?|lib(mvec|pthread|rt|util|resolv|anl)\.so\.\d+)$/;

/** `libz.so.1:inflate`. The name of a function of C++ can have a `:` too. */
const IN_LIBRARY = /^([^:]*\.so[^:]*):([^:].*)$/;

type Open = (path: string) => Promise<OpenImage | { problem: string }>;

/** A program and those of its libraries that are here, to run one of their functions in the emulator. */
export class ProgramFiles {
  private constructor(readonly files: readonly ProgramFile[], private readonly paths: ReadonlyMap<ProgramFile, string>, private readonly scope: LinkScope) {}

  /** `places`: the files and folders where the libraries can be. `open`: opens one, for its names. */
  static async open(path: string, program: OpenImage, places: readonly string[], open: Open): Promise<ProgramFiles | { problem: string }> {
    const scope = await LinkScope.open(path, places);
    if ("problem" in scope) return scope;
    const [, ...libraries] = scope.libraries;
    const here = libraries.filter((library): library is Library & { kind: "found" } => library.kind === "found" && !OF_SYSTEM.test(library.name));
    const paths = new Map<ProgramFile, string>([[{ open: program, name: basename(path) }, path]]);
    for (const { name, path } of here) {
      const opened = await open(path);
      if ("problem" in opened) return opened;
      paths.set({ open: opened, name }, path);
    }
    return new ProgramFiles([...paths.keys()], paths, scope);
  }

  /** The file and the address of a function: one of the program, one that it takes from a library, one that only a library has, or `libz.so.1:inflate`. */
  find(text: string): { path: string; address: Address } | { problem: string } | null {
    const [program, ...libraries] = this.files;
    const [, library, name] = IN_LIBRARY.exec(text) ?? [];
    if (library !== undefined) {
      const file = this.files.find((file) => file.name === library || basename(this.paths.get(file)!) === library);
      if (!file) return { problem: `the program has no library ${library}${this.files.length > 1 ? `. It has ${libraries.map(({ name }) => name).join(", ")}` : ""}` };
      return this.findIn(file, name!) ?? { problem: `there is no function ${name} in ${library}. ${nearNames(file.open.names, name!)}` };
    }
    const { names, functions } = program!.open;
    const found = names.find(text);
    for (const at of found) {
      const start = functions.startOf(at);
      const entry = start === null ? null : functions.at(start);
      const imported = entry?.kind === "stub" && entry.to.kind === "import" ? entry.to.import : functions.importInSlot(at);
      const link = imported && this.scope.link(imported);
      if (link?.kind === "linked" && [...this.paths.values()].includes(link.target.path)) return link.target;
    }
    if (found.length > 0) return null; // the program has it
    for (const file of libraries) {
      const inside = this.findIn(file, text);
      if (inside) return inside;
    }
    return null;
  }

  /** The same files, with one that is open in another way. */
  with(path: string, open: OpenImage): ProgramFile[] {
    return this.files.map((file) => (this.paths.get(file) === path ? { ...file, open } : file));
  }

  /** The libraries that can have an import and are not here, and what the user can do about it. null: none can have it. */
  whereIs(imported: Import): string | null {
    const link = this.scope.link(imported);
    if (link.kind === "ambiguous") return `${link.library}, and more than one file here has that name. Choose one, such as --libraries ${link.candidates[0]}`;
    const missing = link.kind === "libraryNotFound" ? link.libraries.filter((name) => !OF_SYSTEM.test(name)) : [];
    return missing.length === 0 ? null : `${missing.join(", ")}, and then give the folder with --libraries`;
  }

  /** The libraries of the program that are not here. */
  get missing(): readonly string[] {
    return this.scope.libraries.flatMap(({ kind, name }) => (kind !== "found" && !OF_SYSTEM.test(name) ? [name] : []));
  }

  private findIn(file: ProgramFile, name: string): { path: string; address: Address } | { problem: string } | null {
    const { names, functions } = file.open;
    const starts = new Set(names.find(name).filter((at) => functions.startOf(at) === at && functions.at(at)?.kind === "code"));
    const [address] = starts;
    if (address === undefined) return null;
    return starts.size > 1 ? { problem: `more than one function of ${file.name} has the name ${name}. Use ${file.name}:0x... with an address` } : { path: this.paths.get(file)!, address };
  }
}
