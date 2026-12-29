import type { Register } from "../../../src/decoder/index.ts";
import { openDecoder } from "../../../src/decoder/index.ts";
import type { DeclaredFunction } from "../../../src/engine/declarations/declarations.ts";
import { analyzeImage, spreadDeclarations } from "../../../src/engine/index.ts";
import { argumentsOf, conventionAt } from "../../../src/engine/inference/convention.ts";
import { followValues } from "../../../src/engine/inference/followValues.ts";
import { solveTypes } from "../../../src/engine/inference/solveTypes.ts";
import { isRecord, nameOfType, pointedBy, shapeOfTyped, type Typed } from "../../../src/engine/inference/typed.ts";
import { LocalVariables } from "../../../src/engine/inference/variables.ts";
import { CallerIndex } from "../../../src/engine/routes/callers.ts";
import { readLibc } from "../../../src/engine/signatures/libc.ts";
import { readAllDebugInfo } from "../../../src/engine/storage/splitDebugFiles.ts";
import { CoreDump, loadImage, readDebugInfo, type TypeTable } from "../../../src/loaders/index.ts";
import type { Address } from "../../../src/shared/index.ts";

/** How far the types go when somebody declares a few functions of a program without debug information. */
export interface SpreadMeasure {
  /** The instructions that use memory through a pointer to a record, outside the declared functions. */
  pointers: number;
  declared: number;
  right: number;
  /** One record starts with the other one, so both have the same address. */
  firstMember: number;
  wrong: number;
  problems: string[];
}

/** How many types to declare: the ones that the program uses most. */
const TYPES = 10;
/** As in `describeValues.ts`. */
const MAX_SIZE = 100_000;

interface Real { type: Typed; at: Address; function: Address }

/**
 * Declares the most used records, each one in the function with most callers among the ones that take it. That is what a
 * person could choose without knowing the answer. Then it compares the other functions with the debug information.
 */
export async function measureSpread(path: string): Promise<SpreadMeasure | null> {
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
  const open = analyzeImage(decoder, plain, await readDebugInfo(plain, loaded.bytes), loaded.bytes, { libraryTypes: libc });

  const real = findPointers();
  const uses = new Map<string, number>();
  for (const { type } of real) uses.set(nameOfType(type), (uses.get(nameOfType(type)) ?? 0) + 1);
  const chosen = [...uses].sort(([a, i], [b, j]) => j - i || (a < b ? -1 : 1)).slice(0, TYPES).map(([name]) => name);
  const callers = new CallerIndex(open, null);
  const declared = new Map<Address, DeclaredFunction>();
  for (const name of chosen) {
    const best = [...all.debugFunctions].filter(([at]) => open.functions.at(at)?.kind === "code" && takes(at, name))
      .map(([at, entry]) => ({ at, entry, callers: callers.of(at).steps.length })).sort((a, b) => b.callers - a.callers || (a.at < b.at ? -1 : 1))[0];
    if (best) declared.set(best.at, { by: "user", function: best.entry });
  }
  // Only the chosen records are declared, so the names of C++ functions say nothing about the others.
  const ids = [...debug.types.ids].filter((id) => chosen.includes(nameOfType({ types: debug.types, id })));
  const types: TypeTable = { ids, get: (id) => debug.types.get(id) };
  open.declarations.replace("measure", { functions: declared, headers: new Map(), types, written: new Set() });
  for (const _ of spreadDeclarations(open));

  const result: SpreadMeasure = { pointers: 0, declared: declared.size, right: 0, firstMember: 0, wrong: 0, problems: [] };
  const deduced = new Map([...new Set(real.map((each) => each.function))].map((at) => [at, targetsOf(at)]));
  for (const { type, at, function: start } of real) {
    if (declared.has(start)) continue;
    result.pointers++;
    const found = deduced.get(start)!.get(at);
    if (!found) continue;
    const [name, other] = [plainName(type), plainName(found)];
    if (name === other) result.right++;
    else if (startsWith(type, other) || startsWith(found, name)) result.firstMember++;
    else {
      result.wrong++;
      result.problems.push(`${all.names.ofFunction(start)} at 0x${at.toString(16)}: a pointer to ${name}, and gander says ${other}`);
    }
  }
  return result;

  function takes(at: Address, name: string): boolean {
    const signature = all.signatures.at(at);
    return signature !== null && argumentsOf(conventionAt(all, at), signature).some(({ type }) => {
      const target = type && pointedBy(type);
      return target !== null && nameOfType(target) === name;
    });
  }

  /** The pointers to records, from the variables of the debug information. */
  function findPointers(): Real[] {
    return [...all.functions].flatMap((entry) => {
      const known = entry.kind === "code" && all.debugFunctions.get(entry.address);
      if (!known || entry.ranges.reduce((total, { size }) => total + size, 0) > MAX_SIZE) return [];
      const flow = followValues(all, entry);
      const variables = new LocalVariables(known, debug.types, flow);
      return [...flow.steps].flatMap(([at, { base, instruction: { access, operation } }]) => {
        const register: Register | null = access?.base ?? (operation.kind === "address" ? operation.of.base : null);
        const variable = base && register !== null ? variables.inRegister(register, at) : null;
        const type = variable && variable.type !== null ? pointedBy({ types: debug.types, id: variable.type }) : null;
        return type && isRecord(shapeOfTyped(type)) ? [{ type, at, function: entry.address }] : [];
      });
    });
  }

  /** The records that gander says that the registers point to, because of the declarations. */
  function targetsOf(start: Address): Map<Address, Typed> {
    const entry = open.functions.at(start);
    if (entry?.kind !== "code") return new Map();
    const flow = followValues(open, entry);
    solveTypes(open, flow, new LocalVariables(undefined, open.debug.types, flow), open.declarations.spread?.hints(entry, flow));
    return new Map([...flow.steps].flatMap(([at, { base }]) => (base?.target && base.provenance !== null && "at" in base.provenance.origin && isRecord(shapeOfTyped(base.target)) ? [[at, base.target]] : [])));
  }
}

const plainName = (type: Typed) => nameOfType(type).replace(/^const /, "");

/** The first member of the record has the name, perhaps inside others. */
function startsWith({ types, id }: Typed, name: string, depth = 0): boolean {
  const shape = shapeOfTyped({ types, id });
  const first = isRecord(shape) ? shape.members.filter(({ kind, offset }) => kind !== "virtualBase" && Number(offset) === 0).map(({ type }) => type) : [];
  return depth < 8 && first.some((inside) => inside !== null && (plainName({ types, id: inside }) === name || startsWith({ types, id: inside }, name, depth + 1)));
}
