import { type Address, address } from "../../shared/index.ts";

/**
 * Where things are in the memory of an emulated program. Linux gives the same addresses to programs,
 * so no image is made for them, and the user can tell what an address is by how it starts.
 */

/** Where an image goes when it can move. At its own addresses, a null pointer would point to it. */
export const IMAGE = 0x5555_5555_0000n;

/** The libraries that come with the program, one after the other. */
export const libraryAddress = (index: number): bigint => 0x7d00_0000_0000n + BigInt(index) * 0x1_0000_0000n;

/** The memory that the user gives as arguments. Each one is alone, and the program can use only its bytes. */
export const ARGUMENTS = 0x7e00_0000_0000n;
export const ARGUMENT_SPACING = 0x1_0000_0000n;
/** The argument that an address is of, also when it is before or after its memory. null: it is of none. */
export const argumentIndex = (at: bigint): number | null => (at >= ARGUMENTS && at < IMPORTS ? Number((at - ARGUMENTS) / ARGUMENT_SPACING) : null);

/** Each import has some addresses. Reading or writing there stops the program, and so does calling one that gander does not know. */
export const IMPORTS = 0x7f00_0000_0000n;
export const IMPORT_SPACING = 0x1_0000n;

/** Where a library is that the program uses and that is not here. Nothing is there. */
export const libraryNotHere = (index: number): bigint => 0x7f20_0000_0000n + BigInt(index) * 0x1000_0000n;
/** Our libc gives these addresses for the functions that the program looks for while it runs and that nobody has. */
const ASKED = 0x7f40_0000_0000n;
const ASKED_SPACING = 0x10n;
const MOST_ASKED = 1024n;
/** Which one an address is of. null: it is of none. */
export const askedIndex = (at: bigint): number | null => (at >= ASKED && at < ASKED + MOST_ASKED * ASKED_SPACING && at % ASKED_SPACING === 0n ? Number((at - ASKED) / ASKED_SPACING) : null);

/** The memory that malloc gives. */
export const HEAP = address(0x7f80_0000_0000n);

/** The memory that a program gets from `brk`. */
export const BREAK = HEAP + 0x60_0000_0000n;
export const BREAK_SIZE = 0x4000_0000n;

/** What `fs` points to, until the program makes its own thread. The variables of the thread are before it, and what libc knows about the thread is after it. */
export const THREAD = 0x7ff0_0000_0000n;
export const THREAD_SIZE = 0x2000n;
/** More is a damaged file. */
export const MAX_THREAD_DATA = 0x400_0000n;

/** The functions of libc that run for the ones that the program imports. */
export const LIBC = 0x7ff4_0000_0000n;
export const isInLibc = (at: bigint): boolean => at >= LIBC && at < GOROUTINE;

/** The list of the files in the memory, which only our libc reads. */
export const FILES = LIBC + 0x1000_0000n;

/** The goroutine of a function of Go. It is all zeros, so the function thinks that its stack never ends. */
export const GOROUTINE = 0x7ff8_0000_0000n;
export const GOROUTINE_SIZE = 0x1000n;

/** What `gs` points to in a program for Windows: what the system knows about the thread (TEB), and then about the process (PEB). */
export const WINDOWS_THREAD = 0x7ffa_0000_0000n;
export const WINDOWS_PROCESS = WINDOWS_THREAD + 0x2000n;
export const WINDOWS_THREAD_SIZE = 0x3000n;
/** Where the thread variables of each file are, and then these variables. */
export const WINDOWS_VARIABLES = WINDOWS_THREAD + 0x10_0000n;

/** The stack of a program from its first instruction to `main`, with its name and what the system tells it. */
export const START = 0x7ffc_0000_0000n;
export const START_SIZE = 0x8_0000n;

export const STACK = 0x7fff_0000_0000n;
export const STACK_SIZE = 0x80_0000n;
/** Where the first function finds its stack. Some code reads above its own part. */
export const STACK_TOP = STACK + STACK_SIZE - 0x1000n;

/** Nothing is here either. The function returns to this address. */
export const RETURN = address(0x7fff_ffff_0000n);

export const importAddress = (index: number): Address => address(IMPORTS + BigInt(index) * IMPORT_SPACING);
/** The index of the import that has an address. null: it is not of an import. */
export const importIndex = (at: Address): number | null => (at >= IMPORTS && at < libraryNotHere(0) ? Number((at - IMPORTS) / IMPORT_SPACING) : null);
