import type { Decoder } from "../decoder/index.ts";
import { type DebugFunction, type DebugInfo, type Image, readUnwindInfo, type UnwindInfo } from "../loaders/index.ts";
import type { Address } from "../shared/index.ts";
import { Classes } from "./classes/classes.ts";
import { Code } from "./code/code.ts";
import { Declarations } from "./declarations/declarations.ts";
import { NamedEntries } from "./entries/namedEntries.ts";
import type { AnalysisResult } from "./discovery/result.ts";
import { Edits } from "./edits/edits.ts";
import { Functions } from "./discovery/functions.ts";
import { KnownParts } from "./known/knownParts.ts";
import type { Shelf } from "./known/shelf.ts";
import { Memory } from "./memory.ts";
import { Names } from "./names.ts";
import { Relocations } from "./relocations/relocations.ts";
import { Signatures } from "./signatures/signatures.ts";
import { CodeTexts } from "./texts/codeTexts.ts";
import { PointerIndex } from "./uses/pointerIndex.ts";
import { Variables } from "./values/variables.ts";

/** An image with its code decoded. */
export interface OpenImage {
  image: Image;
  debug: DebugInfo;
  /** The functions of `debug` by their first address. */
  debugFunctions: ReadonlyMap<Address, DebugFunction>;
  memory: Memory;
  relocations: Relocations;
  code: Code;
  names: Names;
  /** What comes from libraries that the linker copied into the program. */
  known: KnownParts;
  /** Those of C++ with virtual functions. */
  classes: Classes;
  variables: Variables;
  pointers: PointerIndex;
  /** The tables of records with a name and a function. */
  entries: NamedEntries;
  functions: Functions;
  /** Those that the instructions have, and not the data. */
  codeTexts: CodeTexts;
  /** What the user and agents wrote. */
  edits: Edits;
  signatures: Signatures;
  /** The types that they declared, which count after `loadDeclarations`. */
  declarations: Declarations;
  /** How to go up the stack from each instruction, as the file says it for exceptions. */
  readonly unwindInfo: UnwindInfo;
  /** The functions and types that come with the system of the image, such as those of libc. */
  libraryTypes: DebugInfo | null;
}

/** What is known from outside the file. */
interface Outside { edits?: Edits; libraryTypes?: DebugInfo | null; shelves?: readonly Shelf[] }

/** Opens an image with the functions that the file names. `functions.discover` finds the others. */
export function openImage(decoder: Decoder, image: Image, debug: DebugInfo, bytes: Uint8Array, { edits = new Edits(), libraryTypes = null, shelves = [] }: Outside = {}): OpenImage {
  const memory = new Memory(image, bytes);
  const code = new Code(decoder, image, memory);
  let unwindInfo: UnwindInfo | undefined;
  const unwindInfoOfFile = () => (unwindInfo ??= readUnwindInfo(image, bytes));
  const functions = new Functions(code, memory, image, debug.functions, unwindInfoOfFile, edits.corrections);
  const pointers = new PointerIndex(image, memory);
  const entries = new NamedEntries(memory, code, image, pointers, functions);
  const classes = new Classes(image, memory, pointers, functions, code);
  const known = new KnownParts(image, memory, functions, shelves);
  const names = new Names(debug, image, functions, edits, known, classes);
  const debugFunctions = new Map(debug.functions.map((entry) => [entry.ranges[0]!.start, entry]));
  const declarations = new Declarations();
  return {
    get unwindInfo() { return unwindInfoOfFile(); },
    image, debug, declarations, memory, code, functions, names, known, classes, pointers, entries, edits, debugFunctions, libraryTypes,
    relocations: new Relocations(image, memory),
    codeTexts: new CodeTexts(code, functions),
    signatures: new Signatures(image, debug, debugFunctions, libraryTypes, functions, names, known, declarations),
    variables: new Variables(debug, memory, names),
  };
}

/** What to keep of an image for `restoreAnalysis`. null: `discover` did not end. */
export function analysisOf({ functions: { result }, pointers }: OpenImage): AnalysisResult | null {
  return result && { ...result, pointers: pointers.sorted };
}

/** Uses what `analysisOf` gave for the same file. */
export function restoreAnalysis({ functions, pointers }: OpenImage, result: AnalysisResult): void {
  functions.restore(result);
  pointers.restore(result.pointers);
}

/** Opens an image and finds all its functions, which can take many seconds. */
export function analyzeImage(...input: Parameters<typeof openImage>): OpenImage {
  const opened = openImage(...input);
  for (const _ of opened.functions.discover());
  return opened;
}
