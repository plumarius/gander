import type { Target } from "../../debugger/index.ts";
import { type CoreModule, readLoadedFile } from "../../loaders/index.ts";
import { type Address, address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";
import { fromAuxv } from "./auxv.ts";

/** Enough for the headers of the file and its build ID. */
const START_SIZE = 0x400;
const PAGE = 0x1000n;

/** The program that a process has in its memory. `ready`: its first instruction, which runs after the loader. */
export interface LoadedProgram { module: CoreModule; ready: Address }

/** The open file in a process. null: the process is of another file. */
export async function openFileIn(target: Target, { image, memory }: OpenImage, path: string): Promise<LoadedProgram | null> {
  const { entry, mappings, buildId } = image;
  const [first, last] = [mappings[0]!, mappings.at(-1)!];
  const ready = fromAuxv(await target.about("auxv"), "entry");
  const moved = ready - entry!;
  const start = memory.read(first.address, START_SIZE);
  const inProcess = first.address + moved < 0n ? null : await target.read(address(first.address + moved), start.length);
  if (!inProcess || !Buffer.from(start).equals(inProcess)) return null;
  return { module: { path, start: first.address + moved, end: last.address + last.size + moved, buildId }, ready: address(ready) };
}

/** Any program, from what the memory says. `path`: its name for the process. */
export async function anyProgramIn(target: Target, path: string): Promise<LoadedProgram> {
  const auxv = await target.about("auxv");
  const segments = fromAuxv(auxv, "segments");
  const start = segments - (segments % PAGE); // the headers are together at the start of the file
  const page = await target.read(address(start), Number(PAGE));
  const file = page && readLoadedFile(page);
  return { module: { path, start, end: start + (file?.size ?? 0n), buildId: file?.buildId ?? null }, ready: address(fromAuxv(auxv, "entry")) };
}
