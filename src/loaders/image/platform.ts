/** What a program can count on where it runs. These facts are separate: a program for UEFI has the convention of Windows and not its functions. */
export interface Platform {
  processor: "x86-64";
  /** Decides which functions its libraries have, and what they do. null: it has none that gander knows. */
  system: "linux" | "windows" | null;
  /** How C passes its arguments. `Image.conventions` has the functions that are different. */
  convention: "systemV" | "windows";
}

export const LINUX: Platform = { processor: "x86-64", system: "linux", convention: "systemV" };
