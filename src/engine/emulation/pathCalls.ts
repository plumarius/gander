import { systemCallNumber } from "../debugging/systemCalls.ts";

/**
 * The system calls that find a file by its path. The ones of a group do the same, and each libc has its own: `fopen` calls `open` in musl and `openat` in glibc.
 * A result for one of them is for its group, and only for the files that gander does not know.
 */
const GROUPS = [["open", "openat", "creat"], ["stat", "lstat", "newfstatat"], ["access", "faccessat"], ["unlink", "unlinkat"], ["readlink", "readlinkat"], ["rename"]];

export const isPathCall = (name: string): boolean => GROUPS.flat().includes(name);

/** The numbers of the system calls that get a result with this name. None: it is only a function. */
export function callsNamed(name: string): number[] {
  const names = GROUPS.find((group) => group.includes(name)) ?? [name];
  return names.flatMap((each) => systemCallNumber(each) ?? []);
}
