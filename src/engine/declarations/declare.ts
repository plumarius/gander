import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { DebugFunction, DebugInfo } from "../../loaders/index.ts";
import { loadImage, readDebugInfo } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Author } from "../edits/edit.ts";
import type { Edit, NewEdit } from "../edits/editFile.ts";
import type { Edits } from "../edits/edits.ts";
import type { OpenImage } from "../openImage.ts";
import { pathFrom } from "../project/pathFrom.ts";
import { type HeaderOptions, includeText, objectKey, surroundingsOf } from "./compiler.ts";
import { type DeclaredFunction, NOTHING } from "./declarations.ts";
import { compileWithHeaders, headerFunctionIn } from "./headers.ts";
import { readText } from "./readText.ts";
import { addressIn, type DeclaredText, writeSource, writtenIn } from "./writeSource.ts";

export interface Problem { problem: string }

/**
 * Keeps the types and the functions that a text in C declares. `at`: the function that the text is about. Without it,
 * each function is the one with the same name in the program.
 */
export async function declare(open: OpenImage, text: string, at: Address | null, author: Author): Promise<readonly Edit[] | Problem> {
  const { edits, functions, names } = open;
  const found = await readText(text, textOf(edits).types, surroundingsOf(open));
  if ("problem" in found) return found;
  if (found.length === 0) return { problem: "the text declares nothing" };
  const prototypes = found.filter(({ kind }) => kind === "prototype");
  if (at !== null && prototypes.length !== 1) return { problem: `write one function in C for 0x${at.toString(16)}, and not ${prototypes.length}` };

  const changes: NewEdit[] = [];
  for (const { kind, name, text: value } of found) {
    if (kind === "type") {
      const parts = name.split(", ");
      const other = [...edits.types.keys()].find((known) => known !== name && known.split(", ").some((part) => parts.includes(part)));
      if (other !== undefined) return { problem: `${other} is declared together. Take it away before you declare ${name}` };
      changes.push({ ...author, kind, name, value });
      continue;
    }
    const starts = at !== null ? [at] : names.find(name);
    if (starts.length !== 1) return { problem: starts.length === 0 ? `there is no function ${name}. Say which address it has` : `${starts.length} functions have the name ${name}. Say which address it has` };
    const start = functions.realStart(starts[0]!);
    const entry = functions.at(start); // the whole function, when a part of it starts there
    if (entry?.kind !== "code") return { problem: `there is no function of the program at 0x${start.toString(16)}` };
    changes.push({ ...author, kind, address: entry.address, name, value });
  }
  return change(open, changes);
}

/**
 * Uses the types of a header, and what its functions take and return. `header`: a file, or a name such as `openssl/ssl.h`
 * in one of the folders or in libc.
 */
export async function include(open: OpenImage, header: string, { folders, macros }: HeaderOptions, author: Author): Promise<readonly Edit[] | Problem> {
  const { root } = open.edits;
  const all = folders.map((folder) => pathFrom(root, resolve(folder)));
  if ([...all, ...macros].some((option) => /["\n]/.test(option))) return { problem: "a folder or a macro cannot have quotes" };
  const path = resolve(header);
  return declare(open, existsSync(path) ? includeText(`"${pathFrom(root, path)}"`, { folders: [...new Set([...all, pathFrom(root, dirname(path))])], macros }) : includeText(`<${header}>`, { folders: all, macros }), null, author);
}

/** Takes away the declaration of a function, or of a type by its name, such as `struct conn`, or a header. */
export async function undeclare(open: OpenImage, what: Address | string, author: Author): Promise<readonly Edit[] | Problem> {
  if (typeof what !== "string") {
    const { edits: { prototypes }, functions } = open;
    const start = functions.realStart(what);
    const known = prototypes.get(functions.at(start)?.address ?? start);
    return known ? change(open, [{ ...author, kind: "prototype", address: known.address, name: known.name, value: null }]) : { problem: `nobody declared the function at 0x${what.toString(16)}` };
  }
  const known = [...open.edits.types.keys()].find((name) => name === what || name.split(", ").includes(what) || name === `#include <${what}>` || name === `#include "${pathFrom(open.edits.root, resolve(what))}"`);
  return known === undefined ? { problem: `nobody declared ${what}` } : change(open, [{ ...author, kind: "type", name: known, value: null }]);
}

/** Uses the declarations that the edits have now, when they changed. The answer says why it cannot. */
export async function loadDeclarations(open: OpenImage): Promise<Problem | null> {
  const text = textOf(open.edits);
  const source = writeSource(text);
  if (withNames(source, open.declarations.described.headers, open.edits) === open.declarations.source) return null;
  const compiled = await compileText(open, text);
  if (compiled && "problem" in compiled) {
    open.declarations.replace(source, NOTHING);
    return compiled;
  }
  const headers = new Map((compiled?.functions ?? []).flatMap((entry) => {
    const name = headerFunctionIn(entry.name);
    return name === null ? [] : [[name, entry] as const];
  }));
  const functions = findInProgram(open, headers);
  for (const entry of compiled?.functions ?? []) {
    const address = addressIn(entry.name);
    const edit = address === null ? undefined : open.edits.prototypes.get(address);
    if (edit) functions.set(edit.address, { by: edit.by, function: entry });
  }
  open.declarations.replace(withNames(source, headers, open.edits), { functions, headers, types: compiled?.types ?? null, written: writtenIn(text) });
  return null;
}

/** The functions of the program with the name of one of a header, in the file or because somebody named them. */
function findInProgram({ image: { symbols }, edits }: OpenImage, headers: ReadonlyMap<string, DebugFunction>): Map<Address, DeclaredFunction> {
  const byName = new Map<string, Set<Address>>();
  for (const { name, kind, address } of symbols) if (kind === "function" && headers.has(name)) byName.set(name, (byName.get(name) ?? new Set()).add(address));
  const found = new Map<Address, DeclaredFunction>();
  // With several addresses, they are different functions of different files of the source.
  for (const [name, addresses] of byName) if (addresses.size === 1) for (const address of addresses) found.set(address, { by: "header", function: headers.get(name)! });
  // The name of an agent can be a guess, and then the types are one too.
  for (const { address, value, by } of namedAs(headers, edits)) found.set(address, { by: by === "agent" ? "agent" : "header", function: headers.get(value!)! });
  return found;
}

const namedAs = (headers: ReadonlyMap<string, DebugFunction>, { names }: Edits) => [...names.values()].filter(({ value }) => headers.has(value!));

/** The source, and the names that make a function one of a header. When this changes, the types do too. */
const withNames = (source: string, headers: ReadonlyMap<string, DebugFunction>, edits: Edits) => [source, ...namedAs(headers, edits).map(({ address, value, by }) => `// ${address} ${value} ${by}`)].join("\n");

/** Writes the edits only when all the declarations together still compile. `check`: says what is wrong with the result. */
export async function change(open: OpenImage, changes: readonly NewEdit[], check: (compiled: DebugInfo) => string | null = () => null): Promise<readonly Edit[] | Problem> {
  const compiled = await compileText(open, textOf(open.edits, changes));
  if (compiled && "problem" in compiled) return compiled;
  const problem = compiled && check(compiled);
  if (problem) return { problem };
  const added = open.edits.addAll(changes);
  if ("problem" in added) return added;
  return (await loadDeclarations(open)) ?? added;
}

/** The text of the declarations, as it is after some changes. */
export function textOf(edits: Edits, changes: readonly NewEdit[] = []): DeclaredText {
  const types = new Map(Array.from(edits.types, ([name, { value }]) => [name, value!]));
  const prototypes = new Map(Array.from(edits.prototypes, ([at, { name, value }]) => [at, { name, text: value! }]));
  for (const edit of changes) {
    if (edit.kind === "type") edit.value === null ? types.delete(edit.name) : types.set(edit.name, edit.value);
    if (edit.kind === "prototype") edit.value === null ? prototypes.delete(edit.address) : prototypes.set(edit.address, { name: edit.name, text: edit.value });
  }
  return { types, prototypes };
}

/** null: there is nothing to compile. The object file is kept, so that the same declarations never need the compiler again. */
async function compileText(open: OpenImage, text: DeclaredText): Promise<DebugInfo | Problem | null> {
  if (text.types.size + text.prototypes.size === 0) return null;
  const source = writeSource(text);
  const { edits } = open;
  const around = surroundingsOf(open);
  const key = await objectKey(source, around);
  const known = edits.compiled(key);
  const object = known ?? (await compileWithHeaders(source, around));
  if ("problem" in object) return object;
  const loaded = loadImage(object);
  if (loaded.kind === "unsupported") return { problem: `gander cannot read what the compiler made: ${loaded.reason}` };
  const debug = await readDebugInfo(loaded.image, loaded.bytes);
  // A compiler can end well and leave something out, and then the types would be missing without a word.
  const described = new Set(debug.functions.map(({ name }) => addressIn(name)));
  const missing = [...text.prototypes].find(([address]) => !described.has(address));
  if (missing) return { problem: `the compiler did not describe ${missing[1].name}` };
  if (!known) edits.keepCompiled(key, object);
  return debug;
}
