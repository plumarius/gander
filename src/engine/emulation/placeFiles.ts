import { address } from "../../shared/index.ts";
import { chooseFunctions, chooseTheRest } from "./choose.ts";
import { EmulatedFile, type ProgramFile } from "./emulatedFile.ts";
import { IMAGE, libraryAddress, MAX_THREAD_DATA, THREAD } from "./layout.ts";

const PAGE = 0x1000n;

/** Gives each file its place. `files`: in the order in which the system looks for a name, so the program is the first one. */
export async function placeFiles(files: readonly ProgramFile[]): Promise<EmulatedFile[]> {
  let used = 0n; // of the memory before the thread
  const places = files.map(({ open: { image: { fixedAddress, threadData } } }, i) => {
    const base = fixedAddress ? 0n : i === 0 ? IMAGE : libraryAddress(i);
    const distance = used + (threadData?.distance ?? 0n);
    if (!threadData || threadData.distance <= 0n || distance > MAX_THREAD_DATA) return { base, threadStart: null };
    used = distance + (-distance & (PAGE - 1n)); // the next ones keep their place inside of their alignment
    return { base, threadStart: address(THREAD - distance) };
  });
  const placed = await Promise.all(files.map(async ({ open, name }, i) => {
    const { base, threadStart } = places[i]!;
    return new EmulatedFile(open, name, base, threadStart, await chooseFunctions(open, base));
  }));
  await chooseTheRest(placed);
  return placed;
}
