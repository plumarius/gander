import { findTypes, type NamedType, typeText } from "../../engine/index.ts";
import type { DebugType, DebugVariable, Member, Place, TypeTable } from "../../loaders/index.ts";
import { hex } from "../../shared/index.ts";
import type { Row } from "../output.ts";
import type { CodeCommand } from "./command.ts";
import { describeLine } from "./describeLine.ts";
import { findFunctionByText } from "./findFunction.ts";

export const typeCommands: Record<string, CodeCommand> = {
  types: {
    needs: "code", inProject: "eachFile",
    summary: "The types with a name, from declarations and from the debug information",
    run: ({ debug, declarations }) => [...(declarations.types ? [declarations.types] : []), debug.types].flatMap((types) => findTypes(types).map((type) => ({ kind: type.kind, size: "size" in type ? sizeText(type.size) : null, name: type.name, source: describeLine(type.declared) }))),
  },
  type: {
    needs: "code",
    summary: "What a declared type, or one of the program, of libc or of Windows, has inside, and where",
    args: "<name>",
    run: ({ debug, libraryTypes, declarations }, [name]) => {
      // What the user says first, and then the program, because it can be for another version of libc.
      const types = [...(declarations.types ? [declarations.types] : []), debug.types, ...(libraryTypes ? [libraryTypes.types] : [])].find((types) => findTypes(types, name!).length > 0);
      if (!types) return { problem: `there is no type ${name}` };
      // `typedef struct conn conn` says nothing more than the struct.
      const found = findTypes(types, name!).filter((type) => type.kind !== "alias" || !isRecordNamed(name!, type.of === null ? null : types.get(type.of)));
      // `findTypes` gives one of these only when the image has nothing better.
      if (found.every((type) => type.kind !== "alias" && type.size === null)) return { problem: `${name} is only announced, and the file does not say what it has inside` };
      // Two files of the source can have different types with the same name.
      return found.flatMap((type, i) => describeType(types, type).map((row) => (found.length > 1 ? { definition: i + 1, ...row } : row)));
    },
  },
  variables: {
    needs: "code",
    summary: "The variables of a function and where they are, or the global ones",
    args: "[function]",
    run: (opened, [text]) => {
      const { debugFunctions, debug: { globals, types } } = opened;
      const describe = (kind: string) => (variable: DebugVariable) => ({
        kind, type: typeText(types, variable.type), name: variable.name,
        places: variable.places.map(({ range, place }) => (range ? `${hex(range.start)}-${hex(range.end)}: ${placeText(place)}` : placeText(place))),
      });
      if (text === undefined) return globals.map(describe("global"));
      const found = findFunctionByText(opened, text);
      if ("problem" in found) return found;
      const debug = debugFunctions.get(found.address);
      if (!debug) return { problem: `there is no debug information for ${text}. The command frame has the places of the stack that it uses` };
      return [...debug.parameters.map(describe("parameter")), ...debug.results.map(describe("result")), ...debug.locals.map(describe("local"))];
    },
  },
};

/** How many types without a name are shown inside one. In a damaged file, one can be inside itself. */
const MAX_NAMELESS = 1000;

const isRecordNamed = (name: string, type: DebugType | null) => (type?.kind === "struct" || type?.kind === "union" || type?.kind === "class" || type?.kind === "enum") && type.name === name;

const sizeText = (size: bigint | null) => (size === null ? null : Number(size));

function describeType(types: TypeTable, type: NamedType): Row[] {
  if (type.kind === "alias") return [{ kind: "alias", name: type.name, type: typeText(types, type.of) }];
  if (type.kind === "enum") return type.values.map(({ name, value }) => ({ value: String(value), name }));
  return describeMembers(types, type.members);
}

/** The members, and after one whose type has no name, the ones inside it: `u` and then `u.a`. */
function describeMembers(types: TypeTable, members: readonly Member[], start = 0n, prefix = "", budget = { nameless: MAX_NAMELESS }): Row[] {
  return members.flatMap(({ kind, name, type: of, offset, bits }) => {
    const type = of === null ? null : types.get(of);
    const row = {
      offset: kind === "virtualBase" ? null : hex(start + offset),
      bits: bits && `${bits.first}-${bits.first + bits.count - 1}`,
      kind,
      type: typeText(types, of),
      name: name === null ? null : prefix + name,
    };
    const isRecord = type?.kind === "struct" || type?.kind === "union" || type?.kind === "class";
    if (!isRecord || type.name !== null || budget.nameless-- <= 0) return [row];
    return [row, ...describeMembers(types, type.members, start + offset, `${prefix}${name ?? "(unnamed)"}.`, budget)];
  });
}

function placeText(place: Place): string {
  const at = (register: string, offset: bigint) => `[${register}${offset === 0n ? "" : offset < 0n ? ` - ${hex(-offset)}` : ` + ${hex(offset)}`}]`;
  switch (place.kind) {
    case "address": return hex(place.address);
    case "register": return place.register;
    case "memory": return at(place.register, place.offset);
    case "callFrame": return at("call frame", place.offset);
    case "constant": return `always ${place.value}`;
    case "entryValue": return `${place.register} at the start`;
    case "removedParameter": return "what the caller gives";
    case "bytes": return `always the bytes ${place.bytes.toHex()}`;
    case "computed": return `${place.isValue ? "the result of" : "at the result of"} the DWARF expression ${place.expression.toHex()}`;
    case "pieces": return place.pieces.map(({ size, place }) => `${size} bytes: ${place ? placeText(place) : "(removed)"}`).join(", ");
    case "other": return "(not described)";
  }
}
