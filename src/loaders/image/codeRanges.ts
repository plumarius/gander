import { type Address, address, fileOffset } from "../../shared/index.ts";
import type { Image } from "./image.ts";
import type { Mapping } from "./mapping.ts";

export interface CodeRange { start: Address; end: bigint }

/**
 * Where the file has instructions. The sections say it best, because memory that the program can
 * execute also has headers, and data from old linkers. Without sections, all of that memory counts.
 */
export function findCodeRanges({ sections, mappings }: Pick<Image, "sections" | "mappings">): CodeRange[] {
  const fromSections = sections.flatMap(({ address: start, size, hasCode }) => (hasCode && start !== null ? [{ start, end: start + size }] : []));
  if (fromSections.length > 0) return fromSections;
  return mappings.filter(({ permissions }) => permissions.execute).map(({ address: start, size }) => ({ start, end: start + size }));
}

/** Bytes of the file that are not instructions, as a part of a mapping. */
export type DataPart = Pick<Mapping, "address"> & { source: NonNullable<Mapping["source"]> };

/** Where the file has data. GNU ld before 2.31 (2018) puts `.rodata` in the same mapping as the code, so that one has data too. */
export function findDataParts(image: Pick<Image, "sections" | "mappings">): DataPart[] {
  const code = findCodeRanges(image).toSorted((a, b) => Number(a.start - b.start));
  return image.mappings.flatMap(({ address: start, source, permissions }) => {
    if (!source) return [];
    if (!permissions.execute) return [{ address: start, source }];
    const end = start + source.size;
    const parts: DataPart[] = [];
    let at: bigint = start;
    const addUntil = (next: bigint) => {
      if (next > at) parts.push({ address: address(at), source: { offset: fileOffset(source.offset + at - start), size: next - at } });
    };
    for (const range of code) {
      if (range.end <= at || range.start >= end) continue;
      addUntil(range.start);
      at = range.end;
    }
    addUntil(end);
    return parts;
  });
}
