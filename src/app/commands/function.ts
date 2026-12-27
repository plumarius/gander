import { type Called, type CallTarget, createListing, describeIncoming, findUses, hasTooMuchCode, type KnownPart, locate, markAt, type OpenImage, type Reference, referenceText, typeText } from "../../engine/index.ts";
import { type Address, hex } from "../../shared/index.ts";
import type { CodeCommand } from "./command.ts";
import { instructionOf, instructionText, notesOf } from "./codeLine.ts";
import { describeLine } from "./describeLine.ts";
import { Item, type Row } from "../output.ts";
import { findFunctionByText } from "./findFunction.ts";
import { uniqueItems, useItem } from "./items.ts";

/** How many lines of code are printed without --limit. */
const USUAL_CODE = 400;

export const functionCommand: CodeCommand = {
  needs: "code",
  summary: "All about one function: its code, what it calls, what uses it, its strings and its data",
  args: "<function>",
  run: (opened, [text]) => {
    const found = findFunctionByText(opened, text!);
    if ("problem" in found) return found;
    const { address } = found;
    const mark = markAt(opened, address);
    const rows = createListing(opened, found);
    const references = rows.flatMap((row) => (row.kind === "instruction" ? [row.reference, row.number].filter((found) => found !== null) : []));
    // A call through a register has its functions in the row.
    const called = new Map(rows.flatMap((row) => (row.kind === "instruction" && row.meaning?.called ? [[row.address, row.meaning.called] as const] : [])));
    const jumps = found.kind === "code" ? found.computedJumps.filter((from) => called.has(from)).map((from) => ({ from, to: { kind: "computed" } as const })) : [];
    const calls = found.kind === "code" ? [...found.calls, ...jumps].flatMap(({ from, to }) => {
      const through = called.get(from) ?? null;
      return (through?.targets ?? [to]).map((target) => targetItem(opened, target, through));
    }) : [targetItem(opened, found.to, null)];
    const codeBetween = (start: number, end: number) => rows.slice(start, end).map((row, i, shown) => new Item({ address: hex(row.address), instruction: instructionOf(row), note: notesOf(row, opened, shown[i - 1]) || null }, `${hex(row.address)}  ${instructionText(row, opened, shown[i - 1])}`));
    const name = opened.names.ofFunction(address);
    // Who asks for the next lines has the rest already.
    return { length: rows.length, usual: USUAL_CODE, short: ["usedBy", "calls", "strings", "data"], report: (start, end): Row => (start > 0 ? { address: hex(address), name, code: codeBetween(start, end) } : {
      address: hex(address),
      name,
      signature: opened.signatures.textAt(address),
      library: libraryItem(opened.known.at(address)),
      fromOthers: describeIncoming(opened, address).map(({ place, text, isDisagreement }) => `${place}: ${text}${isDisagreement ? " (they disagree, so gander uses none)" : ""}`),
      returns: opened.functions.neverReturns({ kind: "function", address }) ? "never" : null,
      note: found.kind === "code" && hasTooMuchCode(found) ? "it has more than 100 KB of code, so gander does not follow its values: places of the stack have no names, and calls through registers no targets" : null,
      mark: mark && new Item({ ...mark }, `${mark.mark}, by the ${mark.by}${mark.why ? `: ${mark.why}` : ""}`),
      source: describeLine(opened.debugFunctions.get(address)?.declared ?? null),
      usedBy: uniqueItems(findUses(opened, locate(opened, address)!).map((use) => useItem(opened, use))),
      calls: uniqueItems(calls),
      strings: uniqueItems(references.flatMap((reference) => (reference.kind === "string" ? [new Item({ address: hex(reference.address), text: reference.text }, `${hex(reference.address)} ${referenceText(reference)}`)] : []))),
      data: uniqueItems(references.flatMap((reference) => (isData(opened, reference) ? [dataItem(opened, reference)] : []))),
      code: codeBetween(start, end),
    }) };
  },
};

/** The library that a function without a symbol comes from. */
const libraryItem = (part: KnownPart | null) => (part?.library ? new Item({ ...part.library, names: part.names, by: part.by }, `${part.library.name}${part.library.version ? ` ${part.library.version}` : ""}, ${part.by === "code" ? "which has the same code" : "because of what uses it"}`) : null);

/** `through`: what gander knows about a call that does not have the address itself. */
function targetItem({ names, signatures }: OpenImage, to: CallTarget, through: Called | null): Item {
  const [table, atFirst] = [through?.table ?? null, through?.canChange ?? false];
  const how = [table === null ? "" : `in the table ${hex(table)}${through?.canHaveMore ? ", which can have more" : ""}`, atFirst ? "at first" : ""].filter(Boolean).join(", ");
  const itemOf = (at: Address | null, name: string, signature: string | null, text: string) => new Item({ kind: to.kind, address: at === null ? null : hex(at), name, signature, table: table === null ? null : hex(table), atFirst }, how ? `${text} (${how})` : text);
  switch (to.kind) {
    case "function": {
      const [name, signature] = [names.ofFunction(to.address), signatures.textAt(to.address)];
      return itemOf(to.address, name, signature, `${hex(to.address)} ${signature ?? name}`);
    }
    case "insideFunction": return itemOf(to.address, names.ofFunction(to.function), null, `${hex(to.address)} inside ${names.ofFunction(to.function)}`);
    case "import": {
      const signature = signatures.textOfImport(to.import);
      return itemOf(null, to.import.sourceName, signature, `import ${signature ?? to.import.sourceName}`);
    }
    case "computed": return new Item({ kind: to.kind }, "(an address that the program computes)");
    case "outside": return new Item({ kind: to.kind, address: hex(to.address) }, `${hex(to.address)} (there is no code)`);
  }
}

type DataReference = Extract<Reference, { kind: "symbol" | "inside" | "address" }>;

const isData = ({ functions, memory }: OpenImage, reference: Reference): reference is DataReference => (
  reference.kind === "symbol" || reference.kind === "inside" || (reference.kind === "address" && functions.startOf(reference.address) === null && memory.mappingOf(reference.address) !== null)
);

function dataItem({ variables, debug }: OpenImage, reference: DataReference): Item {
  const { address } = reference;
  const name = reference.kind === "address" ? null : reference.name;
  const variable = variables.at(address);
  const type = variable?.address === address ? typeText(debug.types, variable.type) : null;
  return new Item({ address: hex(address), name, type }, `${hex(address)} ${name ?? "(no name)"}${type ? `: ${type}` : ""}`);
}
