import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { OpenImage } from "../openImage.ts";
import type { Platform } from "../../loaders/index.ts";
import { installZig } from "../../shared/index.ts";
import { hashOf } from "../storage/hash.ts";

/** What `zig cc` has and a plain clang does not is the headers of libc for Linux. */
const DEFAULT = "zig cc";
/** The first ones that know `-std=gnu23`. */
const OLDEST = "zig 0.13 or clang 18";
const IS_TOO_OLD = "invalid value 'gnu23'";
const FLAGS = ["-std=gnu23", "-D_GNU_SOURCE", "-w", "-fno-color-diagnostics", "-fno-caret-diagnostics", "-ferror-limit=0"];
/** Where the types get their sizes: on Windows, and in the firmware that follows its convention, `long` has 4 bytes. The second name makes clang write an ELF file for Windows, because gander reads DWARF only there. */
const targetFlags = (convention: Platform["convention"]) => (convention === "windows" ? ["-target", "x86_64-windows-gnu", "-Xclang", "-triple", "-Xclang", "x86_64-unknown-windows-gnu-elf", "-gdwarf"] : ["-target", "x86_64-linux-gnu"]);
/** `-fno-eliminate...`: without it, the compiler leaves out the types that no function uses. The folder is what the types of a text have as theirs. */
const COMPILE = ["-c", "-g", "-O0", "-fno-builtin", "-fno-sanitize=all", "-fno-asynchronous-unwind-tables", "-fno-eliminate-unused-debug-types", "-ffile-compilation-dir=/declared"];

/** The offsets are in bytes. A place without an offset is in no file, and `includedFrom` says that it is in a header. */
interface FilePlace { offset?: number; tokLen?: number; includedFrom?: unknown }
/** `expansionLoc`: what a macro writes is where the source uses the macro. */
type SyntaxPlace = FilePlace & { expansionLoc?: FilePlace };

export const placeOf = (place: SyntaxPlace): FilePlace => place.expansionLoc ?? place;

/** A declaration at the top of the source, from the syntax tree that clang writes. */
export interface SyntaxNode {
  kind: string;
  name?: string;
  tagUsed?: string;
  /** The record has its members here, and is not only announced. */
  completeDefinition?: boolean;
  /** Of a constant. */
  value?: string;
  type?: { qualType: string };
  /** Of a function that takes more arguments than it says. */
  variadic?: boolean;
  inner?: readonly SyntaxNode[];
  loc: SyntaxPlace;
  range: { begin: SyntaxPlace; end: SyntaxPlace };
}

/** What a header needs. `macros`: such as `WIDTH=8`. */
export interface HeaderOptions { folders: readonly string[]; macros: readonly string[] }

/** One option in the comment after an `#include`. */
const OPTION = / -([ID]) "([^"]+)"/g;

/** A line that includes a header. The options go in a comment, so they stay with the header. */
export function includeText(header: string, { folders, macros }: HeaderOptions): string {
  const options = [...folders.map((folder) => ` -I "${folder}"`), ...macros.map((macro) => ` -D "${macro}"`)];
  return `#include ${header}${options.length === 0 ? "" : ` //${options.join("")}`}`;
}

/** What a source needs around it. `root`: where the paths of its headers start. `convention`: the one of the program. */
export interface Surroundings { root: string | null; convention: Platform["convention"] }

export const surroundingsOf = ({ edits, image }: Pick<OpenImage, "edits" | "image">): Surroundings => ({ root: edits.root, convention: image.platform.convention });

const SOURCE = "declarations.c";
const OBJECT = "declarations.o";

/** The declarations of a source, which has a name for each part in `#line`. With errors, they are the ones that clang could read. */
export async function readSyntax(source: string, { root, convention }: Surroundings): Promise<{ nodes: readonly SyntaxNode[]; errors: string } | { problem: string }> {
  return inFolder(source, async (folder) => {
    // Without `-c`, zig first builds the libc that a program would need, which takes up to half a minute.
    const read = await run(folder, [...targetFlags(convention), ...headerFlags(source, root), "-c", "-fsyntax-only", "-Xclang", "-ast-dump=json", SOURCE]);
    if ("problem" in read) return read;
    // zig also expects an object file, and says that it is missing. That is the only error without the name of a part.
    const errors = read.errors.split("\n").filter((line) => !line.startsWith(`${SOURCE}:`)).join("\n");
    return read.output === "" ? { problem: read.errors } : { nodes: (JSON.parse(read.output) as { inner: SyntaxNode[] }).inner, errors };
  });
}

/** What the object file of a source is known by. Another gander can give other flags, and then its object file is another one. */
export const objectKey = (source: string, { convention }: Surroundings): Promise<string> => hashOf(new TextEncoder().encode([...targetFlags(convention), ...FLAGS, ...COMPILE, source].join("\n")));

/** Compiles a source to an object file with debug information. */
export async function compile(source: string, { root, convention }: Surroundings): Promise<Uint8Array<ArrayBuffer> | { problem: string }> {
  return inFolder(source, async (folder) => {
    const made = await run(folder, [...targetFlags(convention), ...headerFlags(source, root), ...COMPILE, SOURCE, "-o", OBJECT]);
    if ("problem" in made) return made;
    return made.errors === "" ? Bun.file(join(folder, OBJECT)).bytes() : { problem: made.errors };
  });
}

/** The options of all the headers of a source. The folders go after the ones of libc, because they can have another libc, as `/usr/include` does. */
function headerFlags(source: string, root: string | null): string[] {
  const options = Array.from(source.matchAll(/^#include .*$/gm)).flatMap(([line]) => [...line.matchAll(OPTION)]);
  return [...(root === null ? [] : ["-iquote", root]), ...options.flatMap(([, kind, value]) => (kind === "I" ? ["-idirafter", resolve(root ?? "/", value!)] : ["-D", value!]))];
}

async function inFolder<T>(source: string, work: (folder: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), "gander-c-"));
  try {
    await Bun.write(join(folder, SOURCE), source);
    return await work(folder);
  } finally {
    await rm(folder, { recursive: true });
  }
}

/** `errors`: empty when it ended well. `problem`: there is no compiler, or it is too old. */
async function run(folder: string, flags: readonly string[]): Promise<{ output: string; errors: string } | { problem: string }> {
  const [program, ...first] = (process.env.GANDER_CC ?? DEFAULT).split(" ");
  if (!Bun.which(program!)) return { problem: `gander reads C with a compiler, and there is no ${program}. It needs ${OLDEST}, or a newer one. Install zig with: ${installZig()}\nOr put another clang in GANDER_CC` };
  const running = Bun.spawn([program!, ...first, ...FLAGS, ...flags], { cwd: folder, stdout: "pipe", stderr: "pipe" });
  const [output, text] = await Promise.all([new Response(running.stdout).text(), new Response(running.stderr).text()]);
  if ((await running.exited) === 0) return { output, errors: "" };
  if (text.includes(IS_TOO_OLD)) return { problem: `${program} is too old: gander needs ${OLDEST}, or a newer one. Install zig with: ${installZig()}` };
  return { output, errors: text.split("\n").filter((line) => line.includes("error:")).join("\n") || text.trim() || `${program} failed` };
}
