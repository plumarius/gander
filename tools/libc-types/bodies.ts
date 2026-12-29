interface Node {
  kind: string; name?: string;
  /** The name of its symbol. */
  mangledName?: string;
  type?: { qualType: string }; inner?: Node[]; variadic?: boolean;
}

export interface Body {
  name: string;
  /** Two functions can have the same one, such as `time` and `_time64` of Windows. */
  symbol: string;
  /** `as`: another name for it. */
  write(as?: string): string;
}

/** The functions of some headers, each one with a body that does nothing. */
export interface Bodies {
  functions: readonly Body[];
  /** The ones that the headers already give a body. */
  inlined: ReadonlySet<string>;
}

/** `__default` cannot lose its underscores. */
const KEYWORDS = new Set(["auto", "break", "case", "char", "const", "default", "do", "double", "else", "enum", "extern", "float", "for", "goto", "if", "inline", "int", "long", "register", "restrict", "return", "short", "signed", "sizeof", "static", "struct", "switch", "typedef", "union", "unsigned", "void", "volatile", "while"]);

/** MinGW-w64 also has the `printf` of Windows as `__ms_printf`, and its own as `__mingw_printf`. */
const OF_COMPILER = /^__(?:builtin|mingw|ms)_/;

/** Asks clang for the functions of a file with headers. `withInlined`: also those that have a body there. */
export async function readBodies(headers: string, flags: readonly string[], withInlined = false): Promise<Bodies> {
  const dump = Bun.spawn(["zig", "cc", ...flags, "-fsyntax-only", "-Xclang", "-ast-dump=json", "-x", "c", headers], { stdout: "pipe", stderr: "ignore" });
  const { inner: declarations } = await new Response(dump.stdout).json() as Node & { inner: Node[] };
  const functions = declarations.filter(({ kind }) => kind === "FunctionDecl").filter(({ name }) => !OF_COMPILER.test(name!));
  const inlined = new Set(functions.filter(({ inner }) => inner?.some(({ kind }) => kind === "CompoundStmt")).map(({ name }) => name!));
  // The last declaration of a name counts.
  const byName = new Map(functions.filter(({ name }) => withInlined || !inlined.has(name!)).map((node) => [node.name!, node]));
  return { functions: [...byName.values()].map((node) => ({ name: node.name!, symbol: node.mangledName!, write: (as = node.name!) => writeBody(node, as) })), inlined };
}

export async function run(...command: string[]): Promise<void> {
  if ((await Bun.spawn(command, { stderr: "inherit" }).exited) !== 0) throw new Error(`${command.slice(0, 2).join(" ")} failed`);
}

function writeBody({ name, type, inner = [], variadic }: Node, as: string): string {
  const parameters = inner.filter(({ kind }) => kind === "ParmVarDecl").map((parameter, i) => {
    const short = parameter.name?.replace(/^_+/, "") ?? `a${i + 1}`;
    return `${typeText(parameter.type!.qualType)} ${KEYWORDS.has(short) ? `_${short}` : short}`;
  });
  if (variadic) parameters.push("...");
  const { qualType } = type!;
  const returns = qualType.slice(0, qualType.indexOf("("));
  return `#undef ${name}\n__typeof__(${returns}) ${as}(${parameters.join(", ") || "void"}) { for (;;); }`;
}

/** clang writes the type inside a va_list, which a program cannot name. */
function typeText(type: string): string {
  // `cdecl` is a macro in the headers of Windows.
  return type === "struct __va_list_tag *" ? "va_list" : `__typeof__(${type.replaceAll(" __attribute__((cdecl))", "")})`;
}
