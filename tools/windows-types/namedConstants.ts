/** What the metadata does not say about constants: it has them without a type, or a parameter that takes them is only a number. */
import type { Declarations } from "./declarations.ts";
import { renamed } from "./renamed.ts";

export interface Constant { name: string; value: bigint }

/** Types that are only another name for a number, and which constants they have. */
const TYPES: Record<string, (constant: Constant & { type: string | null }) => boolean> = {
  HKEY: ({ type }) => type === "HKEY",
  HRESULT: ({ type, name, value }) => type === "HRESULT" && isGeneral(name, value),
  NTSTATUS: ({ type }) => type === "NTSTATUS",
  // The others are the limits of its parts.
  POOL_FLAGS: ({ name }) => /^POOL_FLAG_(?!REQUIRED_|OPTIONAL_|UNUSED_|RESERVED|LAST_)/.test(name),
};
/** The codes of COM, which any library can give. */
const OF_COM = /^(?:E|OLE|OLEOBJ|DV|DRAGDROP|CLASS|REGDB|CO|CLIPBRD|VIEW|MK|DATA|CACHE|CONVERT10|INPLACE|TYPE|DISP|RPC|STG)_[ES]_|^E_(?!INK_|WPD_|FLAGS$|NOTVALIDFORANIMATEDIMAGE$)/;
const ITF = 4n, WIN32 = 7n;

/** Each interface gives its own meaning to a code with 4 in the middle, such as 0x80040201. One with 7 is an error of Windows, which DirectInput and others only named again. */
function isGeneral(name: string, value: bigint): boolean {
  const code = BigInt.asUintN(32, value);
  if (code < 0x10000n) return name === "S_OK" || name === "S_FALSE";
  const facility = (code >> 16n) & 0x7ffn;
  if (facility === ITF) return OF_COM.test(name);
  return facility !== WIN32 || /^(?:E_(?:ACCESSDENIED|OUTOFMEMORY|INVALIDARG|HANDLE)|WININET_E_\w+)$/.test(name);
}

/** Many constants have the same number, and this is the one that programs use. */
const FIRST = ["S_OK", "STATUS_SUCCESS", "ERROR_SUCCESS", "REG_OPTION_NON_VOLATILE"];

export const hasConstants = (type: string) => Object.hasOwn(TYPES, type);

/** Shorter names go first: E_FAIL is more general than one of a single library with the same number. STILL_ACTIVE is STATUS_PENDING, but only for a thread. */
export function constantsOf(type: string, sources: readonly Declarations[]): Constant[] {
  const all = new Map(sources.flatMap((source) => source.constantFields()).filter(TYPES[type]!).map(({ name, value }) => [name, { name, value }]));
  const isLimit = ({ name }: Constant) => /_(?:FIRST|LAST)$/.test(name);
  // Two libraries can give one number to different errors, and then nothing says which one it is. RTWQ has the ones of MF again.
  const familyOf = ({ name }: Constant) => name.replace(/^RTWQ_/, "MF_").split("_")[0];
  const isDoubtful = (same: readonly Constant[]) => type === "HRESULT" && !same.some(({ name }) => OF_COM.test(name) || name.startsWith("S_")) && new Set(same.map(familyOf)).size > 1;
  const clear = [...Map.groupBy(all.values(), ({ value }) => value).values()].filter((same) => !isDoubtful(same)).flat();
  return inOrder(clear.sort((a, b) => Number(isLimit(a)) - Number(isLimit(b)) || Number(isGeneralName(b)) - Number(isGeneralName(a)) || a.name.length - b.name.length));
}

/**
 * `SECURITY_ANONYMOUS` is 0, so a file without options would have it. From 0x10000 to 0x100000, a number is an attribute, a flag and a part of the security, and
 * nothing says which one. And people write GENERIC_READ where the other rights go.
 */
export function correctEnum(name: string, values: readonly Constant[], sources: readonly Declarations[]): Constant[] {
  if (name === "FILE_FLAGS_AND_ATTRIBUTES") return values.filter((entry) => !entry.name.startsWith("PIPE_") && !(entry.value === 0n || (entry.value >= 0x10000n && entry.value <= 0x1f0000n)));
  if (name === "FILE_ACCESS_RIGHTS") return [...values, ...sources.flatMap((source) => source.constantFields()).filter((entry) => /^GENERIC_(?:READ|WRITE|EXECUTE|ALL)$/.test(entry.name)).filter((entry, i, all) => all.findIndex(({ name }) => name === entry.name) === i)];
  return inOrder(values);
}

const isGeneralName = ({ name }: Constant) => name.startsWith("STATUS_") || OF_COM.test(name);
const inOrder = (values: readonly Constant[]) => [...values.filter(({ name }) => FIRST.includes(name)), ...values.filter(({ name }) => !FIRST.includes(name))];

/** The enum of a parameter, by its name. */
const OF_PARAMETER: Record<string, string> = {
  PageProtection: "PAGE_PROTECTION_FLAGS", NewProtection: "PAGE_PROTECTION_FLAGS", SectionPageProtection: "PAGE_PROTECTION_FLAGS", AllocationType: "VIRTUAL_ALLOCATION_TYPE",
  ShareAccess: "FILE_SHARE_MODE", FileAttributes: "FILE_FLAGS_AND_ATTRIBUTES",
};
const OPENS_FILE = /^(?:CreateFile(?:[AW2]|Transacted[AW])|(?:Nt|Zw)(?:Create|Open)File|IoCreateFile\w*|FltCreateFile\w*)$/;

export const enumOfParameter = (functionName: string, parameter: string): string | null =>
  OPENS_FILE.test(functionName) && /^(?:dw)?DesiredAccess$/.test(parameter) ? "FILE_ACCESS_RIGHTS" : /^ExAllocatePool[23]$/.test(functionName) && parameter === "Flags" ? "POOL_FLAGS" : Object.hasOwn(OF_PARAMETER, parameter) ? OF_PARAMETER[parameter]! : null;

/** The first one of `CreateNamedPipe` has other options than the enum that the metadata says. */
export const isOtherEnum = (functionName: string, parameter: string) => /^CreateNamedPipe/.test(functionName) && parameter === "dwOpenMode";

export const literal = (value: bigint) => (value === -(2n ** 63n) ? "(-0x7fffffffffffffffLL - 1)" : value < 0n ? `${value}LL` : `${value}ULL`); // C reads the smallest number as minus a number that does not fit

/** For the functions that come from headers, where `NTSTATUS` is a number: an enum with that name is the same type for C. */
export function enumsForHeaders(enums: ReadonlyMap<string, readonly Constant[]>): string {
  return [...enums].map(([name, values]) => {
    const base = name === "NTSTATUS" ? "long" : "unsigned long";
    const bits = (value: bigint) => (base === "long" ? BigInt.asIntN(32, value) : BigInt.asUintN(32, value));
    return `enum ${name} : ${base} { ${values.map((entry) => `${renamed(entry.name)} = ${literal(bits(entry.value))}`).join(", ")} };`;
  }).join("\n");
}

/** The body that `readBodies` wrote, with those enums. */
export const withEnums = (functionName: string, text: string) => text.replace(/__typeof__\(NTSTATUS ?\)/g, "enum NTSTATUS").replace(/__typeof__\((?:ULONG|DWORD|ACCESS_MASK)\) (\w+)/g, (whole, parameter: string) => {
  const found = enumOfParameter(functionName, parameter);
  return found && HEADER_ENUMS.includes(found) ? `enum ${found} ${parameter}` : whole;
});
export const HEADER_ENUMS = ["NTSTATUS", "FILE_ACCESS_RIGHTS", ...new Set(Object.values(OF_PARAMETER))];
