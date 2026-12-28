import { type ChangedFunction, compareVersions, type DiffLine, diffFunction, type FunctionDiff, type OpenImage, type OtherTextChange, pairVersions, type VersionChange } from "../../engine/index.ts";
import { type Address, hex, signedHex } from "../../shared/index.ts";
import { instructionOf, instructionText, notesOf } from "./codeLine.ts";
import type { CodeCommand } from "./command.ts";
import { Item, type Report, type Row } from "../output.ts";
import { findFunctionByText } from "./findFunction.ts";
import { namedItem } from "./items.ts";

/** How many lines of code are printed without --limit. */
const USUAL_CODE = 400;
/** How many equal lines to show before and after those that changed. */
const AROUND = 3;

export const changesCommands: Record<string, CodeCommand> = {
  changes: {
    needs: "code",
    summary: "What is not the same in another version of the file: its functions, data and strings. With a function, how its code changed. What only moved is the same",
    args: "<new file> [function] [function of the new file]",
    run: async (opened, [path, text, textInNext], _author, { openOther }) => {
      const next = await openOther(path!);
      if ("problem" in next) return next;
      const matches = pairVersions(opened, next);
      if (text === undefined) return Object.assign(compareVersions(opened, next, matches).map((change) => describeChange(opened, next, change)), { ifEmpty: "The functions, the data and the strings are the same" });
      const from = findFunctionByText(opened, text);
      if ("problem" in from) return from;
      let to: Address | undefined = matches.functions.get(from.address)?.to;
      if (textInNext !== undefined) {
        const found = findFunctionByText(next, textInNext);
        if ("problem" in found) return { problem: `${path}: ${found.problem}` };
        to = found.address;
      }
      if (to === undefined) return { problem: `gander does not know which function of ${path} is ${text}. Without a function, this command shows which ones are new there. Give one of them after ${text}` };
      if (!matches.old.has(from.address)) return { problem: `${text} only jumps to a library` };
      if (!matches.next.has(to)) return { problem: `${path}: ${textInNext} only jumps to a library` };
      return describeDiff(opened, next, from.address, to, diffFunction(opened, next, matches, from.address, to));
    },
  },
};

function describeChange(old: OpenImage, next: OpenImage, change: VersionChange): Row {
  if (change.kind === "functions") return describeAlike(change);
  const { kind, from, to } = change;
  const item = (opened: OpenImage, at: Address | null) => {
    const name = at === null ? null : kind === "function" ? opened.names.ofFunction(at) : opened.names.at(at);
    return at === null ? null : new Item({ address: hex(at), name }, name === null ? hex(at) : `${hex(at)} ${name}`);
  };
  return { change: from === null ? "new" : to === null ? "gone" : "changed", kind, old: item(old, from), new: item(next, to), note: noteOf(old, next, change) };
}

/** How many of the functions of one row have their addresses in the text. The JSON has all. */
const MAX_ALIKE = 3;

function describeAlike({ text, pairs }: OtherTextChange): Row {
  const item = (all: readonly Address[]) => new Item(all.map(hex), `${all.slice(0, MAX_ALIKE).map(hex).join(", ")}${all.length > MAX_ALIKE ? `, and ${all.length - MAX_ALIKE} more` : ""}`);
  return { change: "changed", kind: "functions", old: item(pairs.map(({ from }) => from)), new: item(pairs.map(({ to }) => to)), note: `Only another text in these ${pairs.length} functions: ${quoteShort(text.from)} -> ${quoteShort(text.to)}. A number in the same call, such as the line of the source, can be another one too` };
}

function noteOf(old: OpenImage, next: OpenImage, change: Exclude<VersionChange, OtherTextChange>): string | null {
  if (change.kind === "string") return change.text;
  if (change.from === null) return listOf("Uses the flag", change.flags)[0] ?? null;
  if (change.to === null) return null;
  if (change.kind === "function") return [...listOf("New flag", change.flags), ...signsOf(change.what), `${change.same} of ${change.count} instructions are the same${change.added === 0 ? "" : `, and ${change.added} new`}${change.isSure ? "" : ". It is probably this function"}`].join(". ");
  const textOf = (open: OpenImage, value: Uint8Array | Address) => (value instanceof Uint8Array ? value.toHex() || "nothing" : open.names.at(open.functions.realStart(value)) ?? hex(value));
  const [before, after] = [textOf(old, change.before), textOf(next, change.after)];
  return `at +${hex(BigInt(change.offset))}: ${before} -> ${after}${before === after ? ", where the new file has something else" : ""}`;
}

/** How many of each sign a row has. The diff of the function has all. */
const MAX_SIGNS = 3;
const MAX_TEXT = 40;
const quoteShort = (text: string) => JSON.stringify(text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}...` : text);

const listOf = (title: string, all: readonly string[]) => (all.length === 0 ? [] : [`${title}: ${all.slice(0, MAX_SIGNS).join(", ")}${all.length > MAX_SIGNS ? `, and ${all.length - MAX_SIGNS} more` : ""}`]);

function signsOf({ checks, limits, uses, offsets }: ChangedFunction["what"]): string[] {
  const textOf = ({ kind, text }: (typeof uses)[number]) => (kind === "import" ? text : quoteShort(text));
  return [
    ...listOf("New check", checks),
    ...listOf("Other number", limits),
    ...listOf("Now uses", uses.map(textOf)),
    ...listOf("Only other offsets", (offsets ?? []).map(({ from, to }) => `${signedHex(from)} -> ${signedHex(to)}`)),
  ];
}

function describeDiff(old: OpenImage, next: OpenImage, from: Address, to: Address, { lines, slots }: FunctionDiff): Report {
  const isChange = ({ in: where }: DiffLine) => where === "old" || where === "new";
  const isNear = new Set(lines.flatMap((line, index) => (isChange(line) ? Array.from({ length: 2 * AROUND + 1 }, (_, i) => index - AROUND + i) : [])));
  const shown: Item[] = [];
  let hidden: DiffLine[] = [];
  const addHidden = () => {
    if (hidden.length > 0) shown.push(hiddenItem(hidden));
    hidden = [];
  };
  for (const [index, line] of lines.entries()) {
    const isHidden = line.in === "leaves" || line.in === "comes" || !isNear.has(index);
    if (!isHidden || !follows(hidden.at(-1), line)) addHidden();
    if (isHidden) hidden.push(line);
    else shown.push(lineItem(line.in === "old" ? old : next, line));
  }
  addHidden();
  const count = (wanted: DiffLine["in"]) => lines.filter((line) => line.in === wanted).length;
  return { length: shown.length, usual: USUAL_CODE, report: (start, end) => ({
    old: namedItem(from, old.names.ofFunction(from)),
    new: namedItem(to, next.names.ofFunction(to)),
    equal: count("both"), moved: count("comes"), gone: count("old"), added: count("new"),
    movedStack: slots.map(({ from, to }) => new Item({ from: signedHex(from), to: signedHex(to) }, `${placeOnStack(from)} -> ${placeOnStack(to)}`)),
    code: shown.slice(start, end),
  }) };
}

/** No instruction has more bytes. */
const MAX_INSTRUCTION = 15n;

/** The two lines are of the same block. */
function follows(before: DiffLine | undefined, line: DiffLine): boolean {
  if (before?.in !== line.in) return false;
  return !("other" in before) || !("other" in line) || (line.other > before.other && line.other - before.other <= MAX_INSTRUCTION);
}

function hiddenItem(lines: readonly DiffLine[]): Item {
  const [{ in: where, row, ...rest }, count] = [lines[0]!, lines.length];
  if (!("other" in rest)) return new Item({ change: "same", count }, `  (${count} equal)`);
  const [address, other] = [hex(row.address), hex(rest.other)];
  return where === "leaves" ? new Item({ change: "moved", count, address, to: other }, `  (${count} equal, now at ${other})`) : new Item({ change: "moved", count, address, from: other }, `  (${count} equal at ${address}, before at ${other})`);
}

const SIGNS = { old: ["gone", "-"], new: ["new", "+"], both: ["same", " "], leaves: ["moved", " "], comes: ["moved", " "] } as const;

/** As `diff` writes them. An equal line has the address of the new file. */
function lineItem(opened: OpenImage, { in: where, row }: DiffLine): Item {
  const [change, sign] = SIGNS[where];
  return new Item({ change, address: hex(row.address), instruction: instructionOf(row), note: notesOf(row, opened) || null }, `${sign} ${hex(row.address)}  ${instructionText(row, opened)}`);
}

const placeOnStack = (distance: number) => (distance < 0 ? `var_${(-distance).toString(16)}` : `+${hex(BigInt(distance))}`);
