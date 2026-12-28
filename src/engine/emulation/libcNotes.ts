import { address } from "../../shared/index.ts";
import { readInteger } from "../run/integers.ts";
import type { Emulation } from "./emulation.ts";
import { LIBC } from "./layout.ts";
import { loadLibc } from "./ownLibc.ts";
import { readText } from "./programText.ts";

/** Where the libc keeps the texts of `gander_note`: a list of pointers. */
const NOTES_NAME = "gander_notes";
const MAX_NOTE = 200;

/** Where the functions of libc that ran can give another result than the ones of the real glibc, such as `mktime: ...`. */
export async function libcNotes({ files, target }: Emulation): Promise<string[]> {
  const list = (await loadLibc(files[0]!.open.image)).data.get(NOTES_NAME);
  const notes: string[] = [];
  for (let at = 0n; list && at < list.size; at += 8n) {
    const text = await readInteger(target, address(LIBC + list.address + at));
    if (text === 0n) break;
    notes.push((await readText(target, text, MAX_NOTE)) ?? "");
  }
  return notes.filter(Boolean);
}
