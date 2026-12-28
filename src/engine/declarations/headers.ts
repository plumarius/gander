import { compile, placeOf, readSyntax, type Surroundings, type SyntaxNode } from "./compiler.ts";

/** The names of the functions that the source defines for the ones of a header. */
const PREFIX = "header_";

/** The name of the function of a header that a name of the source means. null: it is another one. */
export const headerFunctionIn = (name: string | null) => (name?.startsWith(PREFIX) ? name.slice(PREFIX.length) : null);

/**
 * Compiles a source, and describes the functions that its headers announce. The compiler says nothing about a function
 * without code, so each one gets a definition with the types of the announced one. All of them, because the user can
 * give one of the names to a function later, and that must not need the compiler.
 */
export async function compileWithHeaders(source: string, around: Surroundings): Promise<Uint8Array<ArrayBuffer> | { problem: string }> {
  if (!/^#include/m.test(source)) return compile(source, around);
  const read = await readSyntax(source, around);
  if ("problem" in read) return read;
  const functions = new Map<string, string>();
  for (const node of read.nodes) if (node.kind === "FunctionDecl" && placeOf(node.loc).includedFrom && !functions.has(node.name!)) functions.set(node.name!, define(node));
  for (;;) {
    const object = await compile(`${source}${[...functions.values()].join("\n")}\n`, around);
    if (!("problem" in object)) return object;
    // A macro of a header can change a definition, or a type can have no name. The other functions are still useful.
    const failed = [...functions.keys()].filter((name) => object.problem.includes(`${PREFIX}${name}:`));
    if (failed.length === 0) return object;
    for (const name of failed) functions.delete(name);
  }
}

/** `typeof` takes any type as clang writes it, also `void (*)(int)`, which has its name in the middle in C. */
function define({ name, inner = [], variadic }: SyntaxNode): string {
  const parameters = inner.filter(({ kind }) => kind === "ParmVarDecl").map((each) => ({ name: each.name ?? "", type: `__typeof__(${each.type!.qualType})` }));
  const values = parameters.map(({ type }) => `*(${type} *)0`);
  // The parentheses around the name keep a macro with the same name away.
  return `#line 1 "${PREFIX}${name}"\n__typeof__((${name})(${values.join(", ")})) ${PREFIX}${name}(${[...parameters.map((each) => `${each.type} ${each.name}`), ...(variadic ? ["..."] : [])].join(", ")}) { for (;;); }`;
}
