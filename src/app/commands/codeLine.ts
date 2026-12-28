import { casesText, codeTextsNote, conditionText, lettersIn, type ListingRow, type OpenImage, type Reference, placedText } from "../../engine/index.ts";
import { relocationsNote } from "./relocations.ts";

/** Where the notes start. A longer instruction moves only its own. */
const INSTRUCTION_WIDTH = 44;

export function instructionOf(row: ListingRow): string {
  switch (row.kind) {
    case "part": return `${row.name}:`;
    case "gap": return `(${row.size} bytes not reached)`;
    case "instruction": return `${row.text.mnemonic} ${row.text.operands}`.trim();
  }
}

/** What the number or the address in an instruction is. A jump has its address in the operands, and what is relative to `rip` does not. */
export function numberNotes(instruction: string, { reference, number }: { reference: Reference | null; number: Reference | null }): string[] {
  const names = [reference, number].flatMap((found) => (found ? placedText(found) : []));
  const letters = lettersIn(instruction, reference !== null);
  return [...names.filter((name) => !instruction.includes(name)), ...(letters ? [letters] : [])];
}

/** What a call gives to the function, to put it after the name. */
const givenText = (row: ListingRow & { kind: "instruction" }) => (row.arguments ? `(${row.arguments.join(", ")})` : "");

/** All that gander knows about a row of code. `before`: the row before it in the answer, if there is one. Empty: nothing more than the instruction. */
export function notesOf(row: ListingRow, opened: OpenImage, before?: ListingRow): string {
  const notes = row.kind !== "instruction" ? [] : [
    row.condition && `if ${conditionText(row.condition)}`,
    ...row.cases.map(casesText),
    ...(row.reference && row.arguments ? [`${placedText(row.reference)}${givenText(row)}`] : numberNotes(instructionOf(row), row)),
    codeTextsNote(row.texts),
    row.meaning?.operand && `${row.meaning.operand}${row.reference ? "" : givenText(row)}${row.meaning.from === null ? "" : ` (from ${opened.names.ofFunction(row.meaning.from)})`}`,
    row.meaning?.argument,
    row.neverReturns && "never returns",
    relocationsNote(opened, row, before?.kind === "instruction" ? before : null),
  ];
  return [...notes, row.comment && `comment: ${JSON.stringify(row.comment)}`].filter(Boolean).join("; ");
}

/** Such as `mov edi, dword ptr [r14 + 4]    ; addrinfo->ai_family; domain`. */
export function instructionText(row: ListingRow, opened: OpenImage, before?: ListingRow): string {
  const notes = notesOf(row, opened, before);
  return notes ? `${instructionOf(row).padEnd(INSTRUCTION_WIDTH)}; ${notes}` : instructionOf(row);
}
