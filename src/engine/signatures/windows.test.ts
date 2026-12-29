import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDecoder } from "../../decoder/index.ts";
import { type Import, loadImage, readDebugInfo } from "../../loaders/index.ts";
import { conditionText } from "../inference/conditions.ts";
import { describeValues } from "../inference/describeValues.ts";
import { analyzeImage } from "../openImage.ts";
import { findTypes } from "../types/findTypes.ts";
import { enumText } from "../values/enumText.ts";
import { shapeOf } from "../values/shape.ts";
import { findLibraryFunctions } from "./libraryFunctions.ts";
import { readWindows } from "./windows.ts";

const types = await readWindows();
const bytes = await Bun.file(join(import.meta.dir, "../../../tests/fixtures/pe/emulate.dll")).bytes(); // built from emulate.c
const loaded = loadImage(bytes);
if (loaded.kind !== "loaded") throw new Error(loaded.reason);
const { image } = loaded;
const decoder = await openDecoder();
const debug = await readDebugInfo(image, bytes);
const open = analyzeImage(decoder, image, debug, bytes, { libraryTypes: types });

const imported = (name: string, library: string): Import => ({ name, sourceName: name, kind: "function", optional: false, slots: [], from: { kind: "library", library } });

function callsIn(name: string) {
  const entry = open.functions.at(open.names.find(name)[0]!);
  if (entry?.kind !== "code") throw new Error(`${name} has no code`);
  return [...describeValues(open, entry).arguments].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, texts]) => texts.join(", "));
}

test("a call to a function of Windows has all the arguments of its declaration, also the ones on the stack", () => {
  expect(callsIn("open_file")).toEqual(["arg1, GENERIC_READ, FILE_SHARE_READ, 0, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, 0"]);
  expect(callsIn("for_code")).toEqual(["0, 0x1000, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE"]);
  expect(callsIn("cut")).toEqual(['arg1, 4, "%s", arg2']);
});

test("a condition has the name of the number that a result or a member can be", () => {
  const entry = open.functions.at(open.names.find("why")[0]!)!;
  if (entry.kind !== "code") throw new Error("why has no code");
  const conditions = [...describeValues(open, entry).conditions].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, condition]) => conditionText(condition));
  expect(conditions).toEqual(["GetLastError() != ERROR_ACCESS_DENIED", "MEMORY_BASIC_INFORMATION.State != MEM_FREE", "MEMORY_BASIC_INFORMATION.State != 0"]);
});

test("a function of a library that is not a part of Windows has no signature, also with a name that Windows has", () => {
  const { ofImport } = findLibraryFunctions(image, types);
  expect(open.signatures.ofImport(image.imports.find(({ name }) => name === "OpenThing")!)).toBeNull();
  expect(ofImport(imported("CreateFileW", "things.dll"))).toBeNull();
  // An API set, a library with the functions of another one, the C library of a compiler, and other letters.
  for (const library of ["api-ms-win-core-file-l1-1-0.dll", "kernelbase.dll", "KERNEL32.dll"]) expect(ofImport(imported("CreateFileW", library))?.parameters).toHaveLength(7);
  expect(ofImport(imported("strlen", "msvcr120.dll"))?.name).toBe("strlen");
  expect(ofImport(imported("connect", "WSOCK32.dll"))?.parameters).toHaveLength(3);
  // tbs.dll and dsound.dll have different functions with this name.
  expect(ofImport(imported("GetDeviceID", "tbs.dll"))).toBeNull();
});

test("a second name of a function has the signature of the first one", () => {
  const { named } = findLibraryFunctions(image, types);
  expect([named("_o_rand")?.name, named("_o_missing")]).toEqual(["rand", null]);
  // The headers of the kernel have only one of the two.
  for (const name of ["NtClose", "ZwClose"]) expect(named(name)?.parameters).toHaveLength(1);
});

test("the functions of C are the ones that the libraries export, and not the ones that the headers make of them", () => {
  const { named } = findLibraryFunctions(image, types);
  const namesOf = (name: string) => named(name)?.parameters.map(({ name }) => name);
  expect(["swprintf", "time", "_time64"].map(namesOf)).toEqual([["Dest", "Format"], ["Time"], ["Time"]]);
});

test("a function with the names of two others has a signature only when both have the same", () => {
  const symbol = image.symbols.find(({ name }) => name === "for_code")!;
  const signatureWith = (...names: string[]) => {
    const symbols = names.map((name) => ({ ...symbol, name }));
    return analyzeImage(decoder, { ...image, ownName: "kernel32.dll", symbols }, debug, bytes, { libraryTypes: types }).signatures.textAt(symbol.address);
  };
  expect(signatureWith("CloseHandle")).toStartWith("BOOL ");
  expect(signatureWith("CloseHandle", "FindClose")).toStartWith("BOOL ");
  expect(signatureWith("CloseHandle", "CreateFileW")).toBeNull();
});

test("the functions of a library of Windows have their signatures inside of it, and the ones of another program do not", () => {
  const isProgram = (ownName: string | null) => findLibraryFunctions({ ...image, ownName }, types).isProgram();
  expect(["KERNEL32.dll", "emulate.dll", null].map(isProgram)).toEqual([true, false, false]);
});

test("the types of Windows have the sizes that its compiler gives them", () => {
  const sizes = new Map<string, number>();
  for (const id of types.types.ids) {
    const type = types.types.get(id);
    if (type.kind === "struct" && type.name) sizes.set(type.name, Number(type.size));
  }
  // IMAGE_FILE_HEADER needs 2-byte rules, and the fields of BITMAPFILEHEADER are not aligned.
  expect(["IMAGE_FILE_HEADER", "BITMAPFILEHEADER", "OVERLAPPED", "CONTEXT", "PROCESS_INFORMATION"].map((name) => sizes.get(name) ?? sizes.get(`_${name}`))).toEqual([20, 14, 32, 1232, 24]);
});

test("an enum has all its values, also the ones that another enum has", () => {
  const [logon] = findTypes(types.types, "SECURITY_LOGON_TYPE").filter((type) => type.kind === "enum");
  expect(logon?.values.slice(0, 3).map(({ name, value }) => [name, Number(value)])).toEqual([["UndefinedLogonType", 0], ["Interactive", 2], ["Network", 3]]);
});

test("an error has the name that any program can get, and one that depends on the library has none", () => {
  const result = shapeOf(types.types, types.functions.find(({ name }) => name === "CoCreateInstance")!.returns);
  if (result?.kind !== "enum") throw new Error("HRESULT has no names");
  // The third one is DIERR_NOTFOUND for DirectInput, and the last one is many things.
  expect([0x80040154n, 0x80070005n, 0x80070002n, 0x80040201n].map((code) => enumText(result, code, 32))).toEqual(["REGDB_E_CLASSNOTREG", "E_ACCESSDENIED", null, null]);
});

test("each function has only the names that it takes, where Windows gives one number to several", () => {
  const textFor = (name: string, parameter: number, value: bigint) => {
    const type = shapeOf(types.types, types.functions.find((each) => each.name === name)!.parameters[parameter]!.type!);
    if (type?.kind !== "enum") throw new Error(`${name} takes no names`);
    return enumText(type, value, 32);
  };
  expect(["OpenEventW", "OpenSemaphoreW", "OpenWaitableTimerW"].map((name) => textFor(name, 0, 0x1f0003n))).toEqual(["EVENT_ALL_ACCESS", "SEMAPHORE_ALL_ACCESS", "TIMER_ALL_ACCESS"]);
  expect([textFor("CreateFileMappingW", 2, 0x88000004n), textFor("VirtualAlloc", 3, 0x40000040n)]).toEqual(["PAGE_READWRITE | SEC_COMMIT | SEC_LARGE_PAGES", "PAGE_EXECUTE_READWRITE | PAGE_TARGETS_INVALID"]);
  expect([textFor("PFXImportCertStore", 2, 0x8001n), textFor("NCryptSignHash", 7, 8n), textFor("AppendMenuW", 1, 0n)]).toEqual(["CRYPT_EXPORTABLE | PKCS12_NO_PERSIST_KEY", "NCRYPT_PAD_PSS_FLAG", "MF_STRING"]);
  expect([textFor("NtMapViewOfSection", 8, 0x400000n), textFor("NCryptSetProperty", 4, 8n), textFor("CreateWindowExW", 3, 0x50010001n)]).toEqual([null, null, null]);
  expect(textFor("OpenProcessToken", 1, 0x28n)).toBe("TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY");
  // The keyboard has other names for 1, 2 and 4 than the screen.
  expect(textFor("SetConsoleMode", 1, 7n)).toBeNull();
  expect([textFor("OpenProcess", 0, 0x101000n), textFor("RegOpenKeyExW", 3, 0x20119n), textFor("VirtualAlloc", 2, 0x103000n)]).toEqual(["PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE", "KEY_READ | KEY_WOW64_64KEY", "MEM_COMMIT | MEM_RESERVE | MEM_TOP_DOWN"]);
  expect([textFor("CreateWindowExW", 3, 0x10cf0000n), textFor("MsgWaitForMultipleObjects", 4, 0x1cffn), textFor("MsgWaitForMultipleObjects", 4, 0x4ffn)]).toEqual(["WS_OVERLAPPEDWINDOW | WS_VISIBLE", "QS_ALLINPUT", "QS_ALLINPUT"]);
});
