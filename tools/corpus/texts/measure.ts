import { openDecoder } from "../../../src/decoder/index.ts";
import { analyzeImage } from "../../../src/engine/index.ts";
import { readString, readTypedString } from "../../../src/engine/listing/reference.ts";
import { CoreDump, loadImage, readDebugInfo } from "../../../src/loaders/index.ts";
import { hex } from "../../../src/shared/index.ts";

const POINTER_SIZE = 8n;
const MIN_TEXT = 2;

export interface TextMeasure {
  /** What the code or a pointer uses, and gander shows as text. */
  texts: number;
  /** Those that are also an address of the program, which only a rule can tell apart. */
  doubtful: Record<string, string>;
  /** What looks like text, and gander takes for a pointer. */
  pointers: number;
}

/** null: gander cannot read the file, or it can move, and then the file marks its pointers. */
export async function measureTexts(path: string): Promise<TextMeasure | null> {
  const bytes = await Bun.file(path).bytes();
  const loaded = CoreDump.isCore(bytes) ? null : loadImage(bytes);
  if (loaded?.kind !== "loaded" || !loaded.image.fixedAddress || loaded.image.type === "object") return null;
  const open = analyzeImage(await openDecoder(), loaded.image, await readDebugInfo(loaded.image, loaded.bytes), loaded.bytes);
  const { memory, code, functions, pointers } = open;
  const used = [functions.result!.references, pointers.sorted].flatMap((references) => [...references.filter((_, i) => i % 2 === 1)]);
  const measure: TextMeasure = { texts: 0, doubtful: {}, pointers: 0 };
  for (const place of [...new Set(used)].sort((a, b) => a - b)) {
    const at = memory.addressOf(place);
    const text = code.isData(at) ? readTypedString(open, at, MIN_TEXT) : null;
    if (text === null) continue;
    if (readString(open, at) === null) {
      measure.pointers++;
      continue;
    }
    measure.texts++;
    const value = at % POINTER_SIZE === 0n ? memory.readPointer(at) : null;
    if (value !== null && memory.mappingOf(value) !== null) measure.doubtful[hex(at)] = text;
  }
  return measure;
}
