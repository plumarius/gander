import { openDecoder } from "../../../src/decoder/index.ts";
import type { CodeFunction } from "../../../src/engine/discovery/function.ts";
import { analyzeImage } from "../../../src/engine/index.ts";
import { followValues } from "../../../src/engine/inference/followValues.ts";
import { solveTypes } from "../../../src/engine/inference/solveTypes.ts";
import { type Typed, nameOfType, pointedBy, shapeOfTyped, sizeOfTyped } from "../../../src/engine/inference/typed.ts";
import { LocalVariables } from "../../../src/engine/inference/variables.ts";
import type { OpenImage } from "../../../src/engine/openImage.ts";
import { readLibc } from "../../../src/engine/signatures/libc.ts";
import { readAllDebugInfo } from "../../../src/engine/storage/splitDebugFiles.ts";
import { CoreDump, loadImage, readDebugInfo } from "../../../src/loaders/index.ts";
import type { Address } from "../../../src/shared/index.ts";

/** How gander does with the pointers that it uses to read memory. */
export interface Deduced {
  /** It says what the pointer points to. */
  typed: number;
  /** It says the type of the first part, as a mutex that is at the start of a record. Both have the same address. */
  firstPart: number;
  wrong: number;
}

export interface Measure {
  /** The instructions that use memory through a register where the debug information puts a pointer. */
  pointers: number;
  /** The functions and the global variables have types, and the local variables do not. */
  withoutLocals: Deduced;
  /** Only the functions of libc have types. */
  withoutDebug: Deduced;
  problems: string[];
}

/** A function with more code than this takes too long, and there are few. */
const MAX_SIZE = 100_000;

/** Compares the types that gander deduces with the debug information. null: the program has none. */
export async function measureTypes(path: string): Promise<Measure | null> {
  const bytes = await Bun.file(path).bytes();
  const loaded = CoreDump.isCore(bytes) ? null : loadImage(bytes);
  if (loaded?.kind !== "loaded") return null;
  const { image } = loaded;
  const debug = await readAllDebugInfo(path, image, loaded.bytes);
  if (debug.functions.length === 0) return null;
  const decoder = await openDecoder();
  const libc = await readLibc();
  const all = analyzeImage(decoder, image, debug, loaded.bytes, { libraryTypes: libc });
  const plain = { ...image, debugSections: [] };
  const withoutDebug = analyzeImage(decoder, plain, await readDebugInfo(plain, loaded.bytes), loaded.bytes, { libraryTypes: libc });

  const result: Measure = { pointers: 0, withoutLocals: { typed: 0, firstPart: 0, wrong: 0 }, withoutDebug: { typed: 0, firstPart: 0, wrong: 0 }, problems: [] };
  for (const entry of all.functions) {
    const known = entry.kind === "code" && all.debugFunctions.get(entry.address);
    if (!known || entry.ranges.reduce((total, { size }) => total + size, 0) > MAX_SIZE) continue;
    const flow = followValues(all, entry);
    const variables = new LocalVariables(known, debug.types, flow);
    const other = withoutDebug.functions.at(entry.address);
    const targets = { withoutLocals: targetsOf(all, entry), withoutDebug: other?.kind === "code" ? targetsOf(withoutDebug, other) : null };
    for (const [at, { base, instruction: { access, operation } }] of flow.steps) {
      const register = access?.base ?? (operation.kind === "address" ? operation.of.base : null);
      const variable = base && register !== null ? variables.inRegister(register, at) : null;
      const real = variable && variable.type !== null ? pointedBy({ types: debug.types, id: variable.type }) : null;
      if (!real) continue;
      result.pointers++;
      for (const how of ["withoutLocals", "withoutDebug"] as const) {
        const deduced = targets[how]?.get(at);
        if (!deduced) continue;
        result[how].typed++;
        if (isSame(deduced, real)) continue;
        const isPart = startsWith(real, deduced) || startsWith(deduced, real);
        result[how][isPart ? "firstPart" : "wrong"]++;
        if (!isPart) result.problems.push(`${how}: ${known.name} at 0x${at.toString(16)}: ${variable!.name} points to ${nameOfType(real)}, and gander says ${nameOfType(deduced)}`);
      }
    }
  }
  return result;
}

/** What gander says that the base register of each instruction points to, without the help of the local variables. */
function targetsOf(open: OpenImage, entry: CodeFunction): Map<Address, Typed> {
  const flow = followValues(open, entry);
  solveTypes(open, flow, new LocalVariables(undefined, open.debug.types, flow));
  return new Map([...flow.steps].flatMap(([at, { base }]) => (base?.target ? [[at, base.target]] : [])));
}

/** C has many names for one type, such as `stat` and `stat64`, so two numbers of the same size are the same, and so are two pointers. */
function isSame(a: Typed, b: Typed): boolean {
  const kind = (typed: Typed) => {
    const shape = shapeOfTyped(typed);
    return shape?.kind === "enum" ? "number" : shape?.kind;
  };
  if (kind(a) !== kind(b)) return false;
  if (kind(a) === "pointer") return true;
  return kind(a) === "number" ? sizeOfTyped(a) === sizeOfTyped(b) : plainName(a) === plainName(b);
}

const plainName = (typed: Typed) => nameOfType(typed).replace(/^const /, "").replace(/64$/, "");

/** The type starts with a value of the other one, perhaps inside others. */
function startsWith(whole: Typed, part: Typed): boolean {
  const { types } = whole;
  const shape = shapeOfTyped(whole);
  const first = shape && "members" in shape ? shape.members.filter(({ kind, offset }) => kind !== "virtualBase" && Number(offset) === 0).map(({ type }) => type) : shape?.kind === "array" ? [shape.of] : [];
  return first.some((id) => id !== null && (isSame({ types, id }, part) || startsWith({ types, id }, part)));
}
