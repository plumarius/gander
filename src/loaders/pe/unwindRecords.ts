import { BadData } from "../badData.ts";
import { DirectoryIndex } from "./header.ts";
import type { PeFile } from "./peFile.ts";

/** Code with the same rules. `info`: where its rules are. All of them are RVAs. */
export interface CodeEntry { start: number; end: number; info: number }

/** What the first instructions do to the stack. `after`: the end of the instruction, from the start of the code. */
export type StackStep = { after: number } & ({ kind: "grow"; size: number } | { kind: "setFrame" });

export interface UnwindRecord {
  steps: StackStep[];
  /** The register that has the place of the frame, with the number of the processor, and how far it is from `rsp` when the code sets it. */
  frame: { register: number; offset: number };
  /** The code that this continues. The steps of that one happened before. */
  parent: CodeEntry | null;
  /** What the function that handles exceptions reads. Each compiler has its own format. null: there is no such function. */
  handlerData: number | null;
}

const ENTRY_SIZE = 12;
const HAS_HANDLER = 3, CHAINED = 4;
const Step = { push: 0, growMuch: 1, grow: 2, setFrame: 3, save: 4, saveFar: 5, epilogue: 6, saveVector: 8, saveVectorFar: 9, interrupt: 10 } as const;
/** How many places of the list each one takes. */
const PLACES: Record<number, number> = { [Step.push]: 1, [Step.growMuch]: 2, [Step.grow]: 1, [Step.setFrame]: 1, [Step.save]: 2, [Step.saveFar]: 3, [Step.epilogue]: 1, [Step.saveVector]: 2, [Step.saveVectorFar]: 3, [Step.interrupt]: 1 };
/** Version 2 also says where the epilogues are. */
const LAST_VERSION = 2;

/** The table of `.pdata`, which has all the functions that use the stack, in order of address. */
export function readCodeEntries(file: PeFile): CodeEntry[] {
  const entries: CodeEntry[] = [];
  const { rva: start, size } = file.header.directory(DirectoryIndex.exceptions);
  if (start > 0) file.part("unwind table", () => {
    const count = Math.floor(size / ENTRY_SIZE);
    for (let i = 0; i < count; i++) {
      const entry = readEntry(file, start + i * ENTRY_SIZE);
      if (entry.start < entry.end) entries.push(entry); // the linker can leave zeros
    }
    file.claim(start, size, "unwind table");
  });
  return entries.sort((a, b) => a.start - b.start);
}

const readEntry = (file: PeFile, at: number): CodeEntry => ({ start: file.u32(at), end: file.u32(at + 4), info: file.u32(at + 8) });

/** Throws `BadData` when gander cannot read it. */
export function readUnwindRecord(file: PeFile, info: number): UnwindRecord {
  // Tools that move code after the link make entries that only name another entry.
  if (info & 1) return { steps: [], frame: { register: 0, offset: 0 }, parent: readEntry(file, info - 1), handlerData: null };
  const version = file.u8(info) & 7;
  if (version === 0 || version > LAST_VERSION) throw new BadData();
  const flags = file.u8(info) >> 3;
  const count = file.u8(info + 2);
  const frame = file.u8(info + 3);
  const steps: StackStep[] = [];
  for (let i = 0; i < count;) {
    const at = info + 4 + i * 2;
    const after = file.u8(at);
    const kind = file.u8(at + 1) & 15;
    const detail = file.u8(at + 1) >> 4;
    const places = PLACES[kind];
    if (places === undefined) throw new BadData();
    if (kind === Step.push) steps.push({ after, kind: "grow", size: 8 });
    if (kind === Step.grow) steps.push({ after, kind: "grow", size: detail * 8 + 8 });
    if (kind === Step.growMuch) steps.push({ after, kind: "grow", size: detail === 0 ? file.u16(at + 2) * 8 : file.u32(at + 2) });
    if (kind === Step.interrupt) steps.push({ after, kind: "grow", size: detail * 8 }); // the processor puts an error code after the address to return to
    if (kind === Step.setFrame) steps.push({ after, kind: "setFrame" });
    i += kind === Step.growMuch && detail !== 0 ? 3 : places;
  }
  const end = info + 4 + (count + (count % 2)) * 2;
  file.claim(info, end - info, "unwind records");
  if (flags & HAS_HANDLER) file.u8(end + 4); // it has to be in the file
  return { steps: steps.reverse(), frame: { register: frame & 15, offset: (frame >> 4) * 16 }, parent: flags & CHAINED ? readEntry(file, end) : null, handlerData: flags & HAS_HANDLER ? end + 4 : null };
}
