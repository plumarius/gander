import { readFileSync } from "node:fs";
import { join } from "node:path";

/** What `demangler/demangle.cpp` exports. */
interface Demangler {
  memory: WebAssembly.Memory;
  malloc(size: number): number;
  free(at: number): void;
  read_names(at: number, size: number): number;
  read_prototypes(at: number, size: number): number;
  read_signatures(at: number, size: number): number;
  answer_size(): number;
}

/** How many names to read together. The memory of the module never gets smaller. */
const BATCH = 20_000;
/** Only these can be names of C++ or Rust, so most files of C never load the module. Those of Microsoft start with `?`. */
const ENCODED = /^(_[ZR]|\?)/;

let demangler: Demangler | null = null;

/** Adds the name in the source to things that have the one of a symbol: `Shape::area` for `_ZNK5Shape4areaEv`. It has no parameters, as in the debug information. */
export function withSourceNames<Named extends { name: string }>(things: readonly Named[]): (Named & { sourceName: string })[] {
  const found = readAll(things.map(({ name }) => name), "read_names");
  return things.map((thing) => ({ ...thing, sourceName: found.get(thing.name) ?? thing.name }));
}

/** What the name of a function of C++ says about it. Only the names of Microsoft say what it returns, and that a method is static. */
export interface Prototype {
  /** The class or the namespace that it is in, such as `gfx::Shape`. "" for none. */
  scope: string;
  /**
   * Only a method of an object can have such a name. "constructor": or a destructor. "method": `const`, `&` or another word is after its parameters.
   * "static": it has no object. null: the name does not prove it.
   */
  proof: "constructor" | "method" | "static" | null;
  /**
   * The caller gives a place for the result. null: the name does not say it.
   * "afterObject": it does not say it either, but only the parameters after the object can be in two places.
   */
  hasResultPlace: boolean | "afterObject" | null;
  /** The types of the parameters, as C++ writes them. */
  parameters: readonly string[];
}

/** The prototypes in names of symbols such as `_ZN5Shape5scaleEi`. The names that have none are left out. */
export function readPrototypes(names: readonly string[]): Map<string, Prototype> {
  return new Map([...readAll(names, "read_prototypes")].flatMap(([name, text]) => {
    // `Box<(3 < 2)>`: these are not brackets.
    // `[](auto &item) {}`: LLVM and GCC do not agree on what the short names in the rest of the symbol mean.
    if (/ [<>]|->|operator|'lambda/.test(text)) return [];
    const [scope, proof, place, parameters] = (name.startsWith("?") ? asOtherCompilers(text) : text).split("\n") as [string, string, string, string];
    return [[name, { scope, proof: PROOFS[proof] ?? null, hasResultPlace: place === "" ? null : place === "?" ? "afterObject" : place === "y", parameters: splitParameters(parameters) }] as const];
  }));
}

const PROOFS: Record<string, Prototype["proof"]> = { c: "constructor", q: "method", s: "static" };

/** Microsoft writes the same types in another way, such as `unsigned __int64 *const`. Only for its names: in `Box<1, &count>` of GCC the space stays. */
export const asOtherCompilers = (text: string) => text.replace(/ (?=[*&])/g, "").replace(/([*&])const/g, "$1 const").replace(/__int64/g, "long long").replace(/`anonymous namespace'/g, "(anonymous namespace)");

/** `(int, std::map<int, char> const&)` has two. */
function splitParameters(text: string): string[] {
  const all: string[] = [];
  let [depth, from] = [0, 1];
  for (let at = 1; at < text.length; at++) {
    const letter = text[at]!;
    if (at === text.length - 1 || (letter === "," && depth === 0)) {
      if (at > from) all.push(text.slice(from, at).trim().replace(/^this /, "")); // C++23 can write the object as a parameter
      from = at + 1;
    } else if ("<([{".includes(letter)) depth++;
    else if (">)]}".includes(letter)) depth--;
  }
  return all.length === 1 && all[0] === "void" ? [] : all;
}

type Reader = "read_names" | "read_prototypes" | "read_signatures";

/** What the demangler says of each name. Those that it cannot read are left out. */
export function readAll(names: readonly string[], reader: Reader): Map<string, string> {
  const encoded = [...new Set(names.filter((name) => ENCODED.test(name)))];
  const found = new Map<string, string>();
  for (let start = 0; start < encoded.length; start += BATCH) {
    const batch = encoded.slice(start, start + BATCH);
    for (const [index, text] of read(batch, reader).entries()) if (text !== "") found.set(batch[index]!, text);
  }
  return found;
}

/**
 * An empty answer: the name is not one of C++ or Rust. A name can be made to need more stack or memory than there is.
 * Then the module stops, so a new one reads each half, until only that name is left without an answer.
 */
function read(names: readonly string[], reader: Reader): string[] {
  try {
    return readTogether(names, reader);
  } catch (error) {
    if (!(error instanceof WebAssembly.RuntimeError || error instanceof RangeError)) throw error;
    demangler = null;
    if (names.length === 1) return [""];
    const half = names.length >> 1;
    return [...read(names.slice(0, half), reader), ...read(names.slice(half), reader)];
  }
}

function readTogether(names: readonly string[], reader: Reader): string[] {
  const { memory, malloc, free, answer_size, [reader]: readBytes } = (demangler ??= load());
  const bytes = Buffer.from(`${names.join("\0")}\0`);
  const at = malloc(bytes.length);
  if (at === 0) throw new RangeError("no memory");
  new Uint8Array(memory.buffer).set(bytes, at);
  const answer = readBytes(at, bytes.length);
  free(at);
  return Buffer.from(memory.buffer, answer, answer_size()).toString().split("\0").slice(0, -1);
}

function load(): Demangler {
  const module = new WebAssembly.Module(readFileSync(join(import.meta.dir, "demangler/demangler.wasm")));
  // The C++ library asks for functions to write files. It only uses them to report its own bugs.
  const imports: WebAssembly.Imports = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module)) ((imports[from] ??= {}) as Record<string, () => number>)[name] = () => 0;
  const { exports } = new WebAssembly.Instance(module, imports);
  (exports._initialize as (() => void) | undefined)?.();
  return exports as unknown as Demangler;
}
