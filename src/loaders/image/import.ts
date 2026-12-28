import type { Address } from "../../shared/index.ts";

export type ImportLibrary =
  | { kind: "named"; library: string; version: string }
  /** Only this library can give it, as in a PE file. */
  | { kind: "library"; library: string }
  /** The file does not say which library has it. */
  | { kind: "any" };

/** Something the image takes from another library. */
export interface Import {
  /** As the file has it, which is what decides the function of the library. */
  name: string;
  /** The one to show, such as `operator new` for `_Znwm`. */
  sourceName: string;
  kind: "function" | "data" | "unknown";
  /** The program can run without it. */
  optional: boolean;
  from: ImportLibrary;
  /** The places where the system writes the address of the import. */
  slots: readonly Address[];
}

/** An import before the loader reads its name. */
export type EncodedImport = Omit<Import, "sourceName">;
