import { placeOf, readSyntax, type Surroundings, type SyntaxNode } from "./compiler.ts";
import { writeTypes } from "./writeSource.ts";

/** A type or a function that a text in C declares. */
export interface Declaration {
  kind: "type" | "prototype";
  /** `struct conn`, `conn_t` or `parse`. A text such as `typedef struct conn { ... } conn_t` declares two names together. */
  name: string;
  text: string;
}

interface Piece { start: number; end: number; nodes: SyntaxNode[] }

/** With the options of `includeText` after it. */
const INCLUDE = /^[ \t]*#[ \t]*include[ \t]*([<"][^>"]+[>"])[ \t]*(\/\/(?: -[ID] "[^"\n]+")+)?[ \t]*$/gm;

/** Splits a text in C into its declarations. `known`: the types that were declared before, by name. */
export async function readText(text: string, known: ReadonlyMap<string, string>, around: Surroundings): Promise<Declaration[] | { problem: string }> {
  const headers = Array.from(text.matchAll(INCLUDE), ([, header, options]): Declaration => ({ kind: "type", name: `#include ${header}`, text: `#include ${header}${options ? ` ${options}` : ""}` }));
  const rest = text.replace(INCLUDE, "");
  if (/^[ \t]*#/m.test(rest)) return { problem: "gander only keeps the #include lines of the preprocessor" };
  const types = new Map([...known, ...headers.map(({ name, text }) => [name, text] as const)]);
  // The text can have a new version of a type, and the source cannot have both. The first look only finds the names, so
  // it does not matter that types are missing.
  const alone = await readAfter("", rest, around);
  if ("problem" in alone) return alone;
  for (const { name } of alone.found) types.delete(name);
  const { found, errors } = await readAfter(writeTypes(types), rest, around).then((read) => ("problem" in read ? { found: [], errors: read.problem } : read));
  return errors === "" ? [...headers, ...found] : { problem: errors };
}

async function readAfter(before: string, text: string, around: Surroundings): Promise<{ found: Declaration[]; errors: string } | { problem: string }> {
  const start = `${before}\n#line 1 "declaration"\n`;
  const source = Buffer.from(`${start}${text}\n;`); // the last one is easy to forget
  const read = await readSyntax(source.toString(), around);
  if ("problem" in read) return read;
  const found: Declaration[] = [];
  for (const piece of splitPieces(read.nodes, Buffer.byteLength(start))) {
    const declaration = describe(piece.nodes, source.subarray(piece.start, piece.end).toString());
    if (declaration && "problem" in declaration) return declaration;
    if (declaration) found.push(declaration);
  }
  return { found, errors: read.errors };
}

/** `typedef struct { ... } a, *b` is several declarations for clang, and one piece of the text. */
function splitPieces(nodes: readonly SyntaxNode[], before: number): Piece[] {
  const pieces: Piece[] = [];
  for (const node of nodes) {
    const [begin, end] = [placeOf(node.range.begin), placeOf(node.range.end)];
    if (node.kind === "EmptyDecl" || placeOf(node.loc).includedFrom || begin.offset === undefined || begin.offset < before || end.offset === undefined) continue;
    const [start, stop] = [begin.offset, end.offset + end.tokLen!];
    const last = pieces.at(-1);
    if (last && start < last.end) {
      last.start = Math.min(last.start, start);
      last.end = Math.max(last.end, stop);
      last.nodes.push(node);
    } else {
      pieces.push({ start, end: stop, nodes: [node] });
    }
  }
  return pieces;
}

/** null: it only announces a type, as `struct conn;` does. */
function describe(nodes: readonly SyntaxNode[], text: string): Declaration | null | { problem: string } {
  const called = nodes.find(({ kind }) => kind === "FunctionDecl");
  if (called) return text.endsWith("}") ? { problem: `write only what ${called.name} takes and returns, without its code` } : { kind: "prototype", name: called.name!, text };
  const names = nodes.flatMap((node) => {
    if (node.name === undefined) return [];
    if (node.kind === "TypedefDecl") return [node.name];
    if (node.kind === "EnumDecl") return [`enum ${node.name}`];
    return node.kind === "RecordDecl" && node.completeDefinition ? [`${node.tagUsed} ${node.name}`] : [];
  });
  if (names.length > 0) return { kind: "type", name: names.join(", "), text };
  if (nodes.every(({ kind, completeDefinition }) => kind === "RecordDecl" && !completeDefinition)) return null;
  return { problem: `gander keeps types with a name and functions, and this is something else: ${text}` };
}
