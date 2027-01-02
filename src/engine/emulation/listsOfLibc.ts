import type { Image, Import } from "../../loaders/index.ts";
import { type Address, address } from "../../shared/index.ts";
import { fileKey } from "../project/libraryFiles.ts";
import { integerBytes } from "../run/integers.ts";
import type { EmulatedFile } from "./emulatedFile.ts";
import { LIBC, libraryNotHere } from "./layout.ts";
import type { OwnLibc } from "./ownLibc.ts";

/** What our libc reads about the program: some numbers for each thing, and its name. */
export interface Listed { numbers: readonly bigint[]; name: string }

/** For our libc, how a library is in a program for Windows. */
const LibraryState = { isHere: 0n, isLoaded: 1n, canLoad: 2n };
/** Each process has them. */
const ALWAYS_LOADED = ["kernel32.dll", "ntdll.dll", "KERNELBASE.dll"];
/** The names of parts of the C library lead to it. */
const OF_C = /^api-ms-win-crt-/i;
const C_LIBRARY = "ucrtbase.dll";
/** Each Windows has them, and a program can ask for them while it runs. */
const ALWAYS_THERE = [C_LIBRARY, "msvcrt.dll", "advapi32.dll", "bcrypt.dll", "bcryptprimitives.dll", "combase.dll", "crypt32.dll", "gdi32.dll", "ole32.dll", "oleaut32.dll", "psapi.dll", "rpcrt4.dll", "sechost.dll", "shell32.dll", "shlwapi.dll", "user32.dll", "version.dll", "winmm.dll", "ws2_32.dll"];

const LOOK_FOR_NAMES = new Set(["GetProcAddress", "dlsym", "dlvsym", "dladdr"]);

/** The files in the memory, with a folder in the name, because a program can look there for more files: how far the system moved each one, where its header is, and where its thread variables are. */
export const listFiles = (files: readonly EmulatedFile[]): Listed[] => files.flatMap((file) => {
  const { header, base, threadStart, name } = file;
  return header === null ? [] : [{ numbers: [base, file.toProgram(header), threadStart ?? 0n], name: name.includes("/") ? name : `./${name}` }]; // without its header, nobody can read it
});

/** The files of a program for Windows, and then the libraries that are not here. */
export function listLibraries(files: readonly EmulatedFile[]): Listed[] {
  const here = files.map((file) => ({ numbers: [LibraryState.isHere, file.start], name: file.name }));
  const known = new Set(files.map(({ name }) => fileKey("windows", name)));
  const images = files.map(({ open }) => open.image);
  const loaded = images.flatMap((image) => image.libraries.filter((name) => !isDelayed(image, name)));
  if (loaded.some((name) => OF_C.test(name))) loaded.push(C_LIBRARY);
  const others = [[LibraryState.isLoaded, [...loaded, ...ALWAYS_LOADED]], [LibraryState.canLoad, [...images.flatMap(({ libraries }) => libraries), ...ALWAYS_THERE]]] as const;
  const notHere = others.flatMap(([state, names]) => names.map((name) => ({ state, name }))).filter(({ name }) => !known.has(fileKey("windows", name)) && known.add(fileKey("windows", name)));
  return [...here, ...notHere.map(({ state, name }, i) => ({ numbers: [state, libraryNotHere(i)], name }))];
}

/** Windows loads it only at the first call to one of its functions. */
function isDelayed({ imports }: Image, library: string): boolean {
  const taken = imports.filter(({ from }) => from.kind === "library" && from.library === library);
  return taken.length > 0 && taken.every(({ optional }) => optional);
}

/** What a program can find by its name while it runs, when no file here has it. `results`: the functions that the user gives a result for. `add`: gives the address that stands for an import. */
export function listNames(files: readonly EmulatedFile[], { names, data }: OwnLibc, results: Iterable<string>, add: (wanted: Import) => bigint): Listed[] {
  const images = files.map(({ open }) => open.image);
  if (!looksForNames(images)) return [];
  const from: Import["from"] = images[0]!.platform.system === "windows" ? { kind: "library", library: ALWAYS_LOADED[0]! } : { kind: "any" };
  const functions = [...names.functions, ...results].map((name) => ({ name, numbers: [add({ name, sourceName: name, kind: "function", optional: false, from, slots: [] })] }));
  return [...functions, ...names.variables.map((name) => ({ name, numbers: [data.get(name)!.address + LIBC] }))];
}

/** The program can ask for any name while it runs. */
export const looksForNames = (images: readonly { imports: readonly Import[] }[]): boolean => images.some(({ imports }) => imports.some(({ name }) => LOOK_FOR_NAMES.has(name)));

/** The bytes of a list at an address: the numbers of each thing and where its name is, and after all of them the names. */
export function listBytes(listed: readonly Listed[], at: Address): Uint8Array {
  const names = listed.map(({ name }) => new TextEncoder().encode(`${name}\0`));
  let next = at + BigInt(listed.reduce((size, { numbers }) => size + (numbers.length + 1) * 8, 0));
  const entries = listed.flatMap(({ numbers }, i) => {
    const entry = [...numbers, address(next)];
    next += BigInt(names[i]!.length);
    return entry;
  });
  return Uint8Array.from(Buffer.concat([...entries.map(integerBytes), ...names, new Uint8Array(1)]));
}
