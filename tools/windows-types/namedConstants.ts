/** What the metadata does not say about constants: it has them without a type, or a parameter that takes them is only a number. */
import type { Declarations } from "./declarations.ts";
import { renamed } from "./renamed.ts";

export interface Constant { name: string; value: bigint }

/** Types that are only another name for a number, and which constants they have. */
const TYPES: Record<string, (constant: { name: string; type: string | null }) => boolean> = {
  HKEY: ({ type }) => type === "HKEY",
  HRESULT: ({ type }) => type === "HRESULT",
  NTSTATUS: ({ type }) => type === "NTSTATUS",
  // The others are the limits of its parts.
  POOL_FLAGS: ({ name }) => /^POOL_FLAG_(?!REQUIRED_|OPTIONAL_|UNUSED_|RESERVED|LAST_)/.test(name),
};
/** Many constants have the same number, and this is the one that programs use. */
const FIRST = ["S_OK", "STATUS_SUCCESS", "ERROR_SUCCESS", "REG_OPTION_NON_VOLATILE"];

export const hasConstants = (type: string) => Object.hasOwn(TYPES, type);

/** Shorter names go first: E_FAIL is more general than one of a single library with the same number. STILL_ACTIVE is STATUS_PENDING, but only for a thread. */
export function constantsOf(type: string, sources: readonly Declarations[]): Constant[] {
  const all = new Map(sources.flatMap((source) => source.constantFields()).filter(TYPES[type]!).map(({ name, value }) => [name, { name, value }]));
  return inOrder([...all.values()].sort((a, b) => Number(/^(?:STATUS|E)_/.test(b.name)) - Number(/^(?:STATUS|E)_/.test(a.name)) || a.name.length - b.name.length));
}

/** `SECURITY_ANONYMOUS` is 0, so a file without options would have it. And people write GENERIC_READ where the others go. */
export function correctEnum(name: string, values: readonly Constant[], sources: readonly Declarations[]): Constant[] {
  if (name === "FILE_FLAGS_AND_ATTRIBUTES") return values.filter((entry) => entry.name !== "SECURITY_ANONYMOUS");
  if (name === "FILE_ACCESS_RIGHTS") return [...values, ...sources.flatMap((source) => source.constantFields()).filter((entry) => /^GENERIC_(?:READ|WRITE|EXECUTE|ALL)$/.test(entry.name)).filter((entry, i, all) => all.findIndex(({ name }) => name === entry.name) === i)];
  return inOrder(values);
}

const inOrder = (values: readonly Constant[]) => [...values.filter(({ name }) => FIRST.includes(name)), ...values.filter(({ name }) => !FIRST.includes(name))];

/** The enum of a parameter, by its name. */
const OF_PARAMETER: Record<string, string> = {
  PageProtection: "PAGE_PROTECTION_FLAGS", NewProtection: "PAGE_PROTECTION_FLAGS", SectionPageProtection: "PAGE_PROTECTION_FLAGS", AllocationType: "VIRTUAL_ALLOCATION_TYPE",
  ShareAccess: "FILE_SHARE_MODE", FileAttributes: "FILE_FLAGS_AND_ATTRIBUTES",
};
const OPENS_FILE = /^(?:CreateFile(?:[AW2]|Transacted[AW])|(?:Nt|Zw)(?:Create|Open)File|IoCreateFile\w*|FltCreateFile\w*)$/;

export const enumOfParameter = (functionName: string, parameter: string): string | null =>
  OPENS_FILE.test(functionName) && /^(?:dw)?DesiredAccess$/.test(parameter) ? "FILE_ACCESS_RIGHTS" : /^ExAllocatePool[23]$/.test(functionName) && parameter === "Flags" ? "POOL_FLAGS" : Object.hasOwn(OF_PARAMETER, parameter) ? OF_PARAMETER[parameter]! : null;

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
