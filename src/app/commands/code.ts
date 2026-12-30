import { type ClassInfo, codePlaceText, countCases, describeValues, findBlocks, findUses, type Hit, locate, search } from "../../engine/index.ts";
import { type Address, hex, signedHex } from "../../shared/index.ts";
import { Item } from "../output.ts";
import { codeCommand } from "./codeAt.ts";
import type { CodeCommand } from "./command.ts";
import { describeLine } from "./describeLine.ts";
import { findFunctionByText } from "./findFunction.ts";
import { namedItem } from "./items.ts";
import { functionCommand } from "./function.ts";

/** In a large program, thousands of long names have the letters of a word far from each other. */
function withText(hits: readonly Hit[], text: string): readonly Hit[] {
  const wanted = text.toLowerCase();
  const exact = hits.filter(({ name, positions }) => positions.length === 0 || name?.toLowerCase().includes(wanted));
  return exact.length > 0 ? exact : hits;
}

/** Most programs of Windows have no RTTI, so this does not say that there are no classes. */
const NO_CLASSES_IN_WINDOWS = "The file has no RTTI for classes with virtual functions, and gander found no names of their tables. A PDB next to the file can have these names";

/** Those whose name has the text, and all the ones that come from them. */
function classesWith(all: readonly ClassInfo[], text: string): readonly ClassInfo[] {
  // A name such as `Square::`vftable'{for `Shape'}` says one base, also when nothing says all of them.
  const basesOf = ({ bases, part }: ClassInfo) => [...bases ?? [], ...part === null ? [] : [part]];
  const wanted = new Set(all.flatMap((entry) => [entry.name, ...basesOf(entry)]).filter((name) => name.toLowerCase().includes(text.toLowerCase())));
  for (let count = -1; count !== wanted.size;) {
    count = wanted.size;
    for (const entry of all) if (basesOf(entry).some((base) => wanted.has(base))) wanted.add(entry.name);
  }
  return all.filter(({ name }) => wanted.has(name));
}

export const codeCommands: Record<string, CodeCommand> = {
  functions: {
    needs: "code", inProject: "eachFile",
    options: ["own"],
    summary: "The functions that gander found",
    run: (opened, _, __, { own }) => {
      const { functions, names, debugFunctions, signatures, known } = opened;
      const libraryOf = (address: Address) => known.at(functions.realStart(address))?.library?.name ?? null;
      const chosen = own ? functions.addresses(0, functions.count).filter((address) => libraryOf(address) === null) : null;
      return {
      length: chosen?.length ?? functions.count,
      slice: (start, end) => (chosen?.slice(start, end) ?? functions.addresses(start, end - start)).map((address) => {
        const entry = functions.at(address)!;
        const uses = findUses(opened, locate(opened, entry.address)!);
        const debug = debugFunctions.get(entry.address);
        return {
          address: hex(entry.address),
          name: names.ofFunction(entry.address),
          kind: entry.kind,
          library: libraryOf(entry.address),
          entry: uses.map(({ from, kind }) => (kind === "pointer" ? opened.entries.at(from)?.name : null)).find((name) => name) ?? null,
          size: entry.kind === "code" ? entry.ranges.reduce((sum, { size }) => sum + size, 0) : entry.size,
          uses: uses.length,
          calls: entry.kind === "code" ? entry.calls.length : 0,
          switches: entry.kind === "code" ? entry.switches.length : 0,
          computedJumps: entry.kind === "code" ? entry.computedJumps.length : 0,
          source: debug ? describeLine(debug.declared) : null,
          signature: signatures.textAt(entry.address),
        };
      }),
      };
    },
  },
  inside: {
    needs: "code", inProject: "eachFile",
    summary: "The libraries that the linker copied into the program, found by their code. The version is the one with the most similar code",
    run: ({ known }) => {
      const rows = [...Map.groupBy(known.all.values(), ({ library }) => library)].flatMap(([library, all]) => {
        const functions = all.filter(({ kind }) => kind === "code").length;
        return library ? [{ library: library.name, version: library.version, functions, data: all.length - functions }] : [];
      });
      return Object.assign(rows.sort((a, b) => b.functions - a.functions), { ifEmpty: "gander knows no library that is in it. gander libraries shows the ones that the system loads, and gander learn libfoo.a teaches another one" });
    },
  },
  function: functionCommand,
  code: codeCommand,
  classes: {
    needs: "code", inProject: "eachFile",
    summary: "The classes of C++ with virtual functions, also without symbols: what they come from, and their functions in order. With a text, those whose name has it, and those that come from them",
    args: "[text]",
    run: ({ image, classes, names }, [text = ""]) => Object.assign(classesWith(classes.all, text).map(({ name, bases, part, table, typeInfo, virtual, imported }) => ({
      name, bases: bases ?? new Item(null, "(not known)"), part, table: table === null ? null : hex(table), typeInfo: typeInfo === null ? null : hex(typeInfo),
      virtual: virtual.map((at, index) => (at === null ? imported[index] ?? "(none)" : namedItem(at, names.ofFunction(at)))),
    })), image.platform.system === "windows" && classes.all.length === 0 ? { ifEmpty: NO_CLASSES_IN_WINDOWS } : {}),
  },
  search: {
    needs: "code", inProject: "eachFile",
    summary: "The functions and data whose name has the text, best first. When none has it, those with its letters in the same order",
    args: "<text>",
    run: (opened, [text]) => withText(search(opened, text!, Infinity).hits, text!).map(({ place, name }) => ({ address: hex(place.at), kind: place.kind === "code" ? "code" : "data", name })),
  },
  switches: {
    needs: "code", inProject: "eachFile",
    summary: "The jumps through tables. The value `first` goes to the first target, the next value to the second, and so on",
    run: (opened) =>
      [...opened.functions].flatMap((entry) => (entry.kind === "code" ? entry.switches : []).map((through) => ({
        address: hex(through.from),
        where: codePlaceText(opened, through.from),
        table: through.table && hex(through.table),
        size: through.size,
        cases: countCases(through),
        first: through.first === null ? null : Number(through.first),
        default: through.otherwise && hex(through.otherwise),
        targets: through.targets.map(hex),
      }))),
  },
  blocks: {
    needs: "code",
    summary: "The basic blocks of a function, with their first and last instruction",
    args: "<function>",
    run: (opened, args) => {
      const found = findFunctionByText(opened, args[0]!);
      if ("problem" in found) return found;
      return findBlocks(opened.code, found).map(({ first, last, instructions }) => ({ first: hex(first), last: hex(last), instructions }));
    },
  },
  frame: {
    needs: "code",
    summary: "The places of the stack that a function uses, and how many bytes there are until the next one",
    args: "<function>",
    run: (opened, args) => {
      const found = findFunctionByText(opened, args[0]!);
      if ("problem" in found) return found;
      if (found.kind !== "code") return { problem: `${args[0]} only jumps to another function` };
      const { frame } = describeValues(opened, found);
      if (!frame) return { problem: `${args[0]} has more than 100 KB of code, and gander does not follow the stack of such a large function` };
      return frame.map(({ offset, uses, ...place }) => ({ offset: signedHex(offset), ...place, uses: uses.length }));
    },
  },
};
