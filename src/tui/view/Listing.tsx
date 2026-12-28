import { casesText, codeTextsNote, conditionText, type Correction, lettersIn, type ListingLine, type Reference, referenceText } from "../../engine/index.ts";
import { hex } from "../../shared/index.ts";
import type { Workspace } from "../model/workspace.ts";
import { theme } from "../theme.ts";
import { CommentText } from "./CommentText.tsx";
import { correctionText } from "./correctionText.ts";
import { MarkText } from "./MarkText.tsx";
import { Operands } from "./Operands.tsx";
import { Panel } from "./Panel.tsx";
import { ReferenceText } from "./ReferenceText.tsx";
import { Row } from "./Row.tsx";

const MNEMONIC_WIDTH = 9;
const OPERANDS_WIDTH = 34;

/** The code of one function. */
export function Listing({ workspace, width, height }: { workspace: Workspace; width: number; height: number }) {
  const { listing, panel, path, project: { runner } } = workspace;
  const { page, selected } = listing;
  const selectedBlock = selected?.kind === "instruction" ? selected.block.first : null;
  return (
    <Panel
      title={(
        <box flexDirection="row" flexShrink={1} overflow="hidden">
          <text fg={theme.bright} wrapMode="none" truncate>{page?.signature ?? page?.name ?? ""}</text>
          {page?.fromOthers.map(({ place, text, isDisagreement }) => <text key={place} fg={isDisagreement ? theme.problem : theme.dim} wrapMode="none" flexShrink={0} paddingLeft={2}>{`${place}: ${text}`}</text>)}
          {page?.neverReturns && !page.corrected.some(isAboutReturns) ? <text fg={theme.dim} wrapMode="none" flexShrink={0} paddingLeft={2}>never returns</text> : null}
          {page && page.corrected.length > 0 ? <text fg={theme.accent} wrapMode="none" flexShrink={0} paddingLeft={2}>{correctionText(page.corrected)}</text> : null}
          {page?.mark ? <MarkText mark={page.mark} /> : null}
        </box>
      )}
      list={listing} width={width} height={height} background={theme.background}
    >
      {listing.visible.map((row, i) => {
        const isHeading = row.kind === "part"; // the row after it has the same address, and the marks
        const hasBreakpoint = !isHeading && runner.breakpoints.has({ path, address: row.address });
        const isAt = !isHeading && runner.isAt(path, row.address);
        return (<Row
          key={`${row.kind} ${row.address}`}
          selection={row !== listing.selected ? "none" : panel === "main" ? "active" : "elsewhere"}
          onClick={() => {
            workspace.update({ panel: "main" });
            listing.select(row.address);
          }}
        >
          <text fg={row.kind === "instruction" && row.block.first === selectedBlock ? theme.accent : theme.border} wrapMode="none" flexShrink={0}>{hasBreakpoint ? "*" : " "}{`${blockMark(row)} `}</text>
          <text fg={hasBreakpoint ? theme.problem : theme.dim} wrapMode="none" flexShrink={0} bg={isAt ? theme.highlight : undefined}>{row.address.toString(16)}</text>
          <text fg={theme.accent} wrapMode="none" flexShrink={0}>{isAt ? "< " : "  "}</text>
          {row.kind === "instruction"
            ? renderInstruction(row, workspace)
            : <text fg={theme.dim} wrapMode="none" flexShrink={0}>{row.kind === "gap" ? `(${row.size} bytes not reached)` : `${row.name}:`}</text>}
          {row.corrected.length > 0 ? <text fg={theme.accent} wrapMode="none" flexShrink={0} paddingLeft={2}>{correctionText(row.corrected)}</text> : null}
          {row.comment === null ? null : <CommentText text={row.comment} />}
          {row.kind === "instruction" ? renderSource(row, listing.visible[i - 1]) : null}
        </Row>);
      })}
    </Panel>
  );
}

const isAboutReturns = ({ kind }: Correction) => kind === "returns";

/** Joins the instructions of a block with a line. */
function blockMark(row: ListingLine): string {
  if (row.kind !== "instruction") return " ";
  const { address, block: { first, last } } = row;
  if (first === last) return "\u2576";
  return address === first ? "\u250c" : address === last ? "\u2514" : "\u2502";
}

/** Not a component, because React in development cannot take props with lists of bigints. */
function renderInstruction(row: ListingLine & { kind: "instruction" }, workspace: Workspace) {
  const { text, target, reference, number, goesTo, numberGoesTo, meaning } = row;
  const follow = goesTo && (() => workspace.open(goesTo));
  // The name takes the place of the address in `call 0x401000`, and goes after the instruction in any other.
  const address = target === null ? "" : hex(target);
  const letters = [...row.cases.map(casesText), lettersIn(`${text.mnemonic} ${text.operands}`, reference !== null), codeTextsNote(row.texts)].filter(Boolean).join("; ");
  const inOperands = reference !== null && address !== "" && text.operands.endsWith(address);
  return (
    <>
      <text fg={theme.accent} wrapMode="none" flexShrink={0}>{`${text.mnemonic} `.padEnd(MNEMONIC_WIDTH)}</text>
      <box flexDirection="row" flexShrink={0} minWidth={OPERANDS_WIDTH} paddingRight={2}>
        <Operands
          text={inOperands ? text.operands.slice(0, -address.length) : text.operands} register={workspace.register}
          onRegister={(register) => workspace.update({ register: register === workspace.register ? null : register })}
        >
          {inOperands ? <ReferenceText kind={reference.kind} text={nameOf(reference)} onFollow={follow} /> : null}
        </Operands>
      </box>
      {row.condition ? <text fg={theme.muted} wrapMode="none" truncate flexShrink={1} paddingRight={2}>{`if ${conditionText(row.condition)}`}</text> : null}
      {meaning ? <text fg={meaning.from === null ? theme.muted : theme.dim} wrapMode="none" flexShrink={0}>{describeMeaning(row, reference !== null && !inOperands)}</text> : null}
      {reference && !inOperands ? <ReferenceText kind={reference.kind} text={referenceText(reference)} onFollow={follow} /> : null}
      {row.arguments ? <text fg={theme.muted} wrapMode="none" truncate flexShrink={1} paddingRight={2}>{`(${row.arguments.join(", ")})`}</text> : null}
      {number ? <box flexShrink={0} paddingLeft={2}><ReferenceText kind={number.kind} text={referenceText(number)} onFollow={numberGoesTo && (() => workspace.open(numberGoesTo))} /></box> : null}
      {letters ? <text fg={theme.data} wrapMode="none" flexShrink={0} paddingLeft={meaning || (reference && !inOperands) ? 2 : 0} paddingRight={2}>{letters}</text> : null}
      {row.neverReturns && !row.corrected.some(isAboutReturns) ? <text fg={theme.dim} wrapMode="none" flexShrink={0} paddingLeft={reference && !inOperands && !row.arguments ? 2 : 0} paddingRight={2}>never returns</text> : null}
    </>
  );
}

/** Such as `domain = it->ai_family`: the parameter of the next call, and what goes in it. */
function describeMeaning({ meaning }: ListingLine & { kind: "instruction" }, hasReference: boolean): string {
  const { operand, argument } = meaning!;
  if (argument === null) return operand ?? "";
  return operand === null && !hasReference ? argument : `${argument} = ${operand ?? ""}`;
}

/** The line of the source, when it is not the one of the row before. */
function renderSource({ source, comment, reference, target, meaning, condition, arguments: given }: ListingLine & { kind: "instruction" }, before: ListingLine | undefined) {
  const lineBefore = before?.kind === "instruction" ? before.source : null;
  if (!source || (source.line === lineBefore?.line && source.file === lineBefore.file)) return null;
  const isFirst = comment === null && ((meaning === null && (reference === null || target !== null)) || condition !== null || given !== null);
  // It is the first to give its place away in a narrow panel.
  return <text fg={theme.dim} wrapMode="none" truncate flexShrink={100} paddingLeft={isFirst ? 0 : 2}>{`${baseName(source.file)}:${source.line}`}</text>;
}

/** The color says that it is an import. */
const nameOf = (reference: Reference) => (reference.kind === "import" ? reference.import.sourceName : referenceText(reference));

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
