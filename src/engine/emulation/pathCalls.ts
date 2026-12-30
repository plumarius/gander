import { systemCallNumber } from "../debugging/systemCalls.ts";

/**
 * The system calls that find a file by its path. The ones of a group do the same, and each libc has its own: `fopen` calls `open` in musl and `openat` in glibc.
 * A result for one of them is for its group, and only for the files that gander does not know. The names that no system call has are of functions that make these calls.
 */
const GROUPS = [["open", "openat", "creat", "open64", "openat64", "creat64", "__open_2", "__open64_2", "__openat_2", "__openat64_2"], ["stat", "lstat", "newfstatat", "stat64", "lstat64", "fstatat", "fstatat64", "__xstat", "__lxstat", "__fxstatat", "__xstat64", "__lxstat64", "__fxstatat64"], ["access", "faccessat"], ["unlink", "unlinkat"], ["readlink", "readlinkat"], ["rename"]];

export const isPathCall = (name: string): boolean => GROUPS.flat().includes(name);

/** The numbers of the system calls that get a result with this name. None: it is only a function. */
export function callsNamed(name: string): number[] {
  const names = GROUPS.find((group) => group.includes(name)) ?? [name];
  return names.flatMap((each) => systemCallNumber(each) ?? []);
}
