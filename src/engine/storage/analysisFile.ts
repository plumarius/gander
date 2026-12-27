import { join } from "node:path";
import type { AnalysisResult } from "../discovery/result.ts";
import { readFlatFile, writeFlatFile } from "./flatFile.ts";

/**
 * The analysis finds something else for the same file. Change it together with the analysis: a test
 * fails when the result of the fixtures changes and this does not.
 */
export const ANALYSIS_VERSION = 29;

const PARTS = {
  starts: Int32Array, moved: Int32Array, entries: Int32Array, stubs: Int32Array, endless: Int32Array, ranges: Int32Array, data: BigUint64Array, references: Uint32Array, pointers: Uint32Array,
} as const satisfies { [Name in keyof AnalysisResult]: unknown };

const NAMES = Object.keys(PARTS) as (keyof typeof PARTS)[];

/** The cache keeps what it knows of a file without corrections, and with the last ones. `corrections`: as `keyOfCorrections` gives them. */
export const cachePath = (folder: string, hash: string, corrections: string, kind: string) => join(folder, `${hash}${corrections && ".corrected"}.${kind}`);

/** The version of what depends on the functions that the analysis found. */
export const versionWith = (corrections: string) => (corrections ? `${ANALYSIS_VERSION}.${corrections}` : ANALYSIS_VERSION);

/** Reads the analysis of the file with a hash. null: there is none, or another version of gander wrote it. */
export function readAnalysis(folder: string, hash: string, corrections = ""): AnalysisResult | null {
  const parts = readFlatFile<keyof AnalysisResult>(cachePath(folder, hash, corrections, "analysis"), versionWith(corrections));
  return parts && Object.fromEntries(NAMES.map((name) => {
    const { buffer, byteOffset, length } = parts[name];
    return [name, new PARTS[name](buffer, byteOffset, length / PARTS[name].BYTES_PER_ELEMENT)];
  })) as unknown as AnalysisResult;
}

export const writeAnalysis = (folder: string, hash: string, result: AnalysisResult, corrections = "") => writeFlatFile(cachePath(folder, hash, corrections, "analysis"), versionWith(corrections), result);
