/** An enum of the metadata can have the options of several functions, and then one number has names that say different things: 0x1f0003 is EVENT_ALL_ACCESS and SEMAPHORE_ALL_ACCESS. */
import type { Constant } from "./namedConstants.ts";

interface Part { name: string; functions: RegExp; has: RegExp }

/** The options that each function takes, by its documentation. Functions that no part has keep the whole enum. */
const PARTS: Record<string, readonly Part[]> = {
  SYNCHRONIZATION_ACCESS_RIGHTS: ["Event", "Mutex", "Semaphore", "Timer"].map((each) => ({
    name: `${each.toUpperCase()}_ACCESS_RIGHTS`, functions: new RegExp(`${each}[AW]?$`), has: new RegExp(`^(?!(?:EVENT|MUTEX|SEMAPHORE|TIMER)_)|^${each.toUpperCase()}_`),
  })),
  PAGE_PROTECTION_FLAGS: [
    { name: "SECTION_PROTECTION_FLAGS", functions: /^CreateFileMapping|CreateSection/, has: /^(?:SEC|PAGE_(?!GRAPHICS|ENCLAVE|REVERT|TARGETS))/ },
    { name: "NEW_PAGE_PROTECTION_FLAGS", functions: /^VirtualProtect|ProtectVirtualMemory$/, has: /^PAGE_(?!ENCLAVE_|TARGETS_INVALID)/ },
    { name: "MEMORY_PROTECTION_FLAGS", functions: /./, has: /^PAGE_(?!ENCLAVE_|REVERT_|TARGETS_NO_UPDATE)/ },
  ],
  // For a view, 0x400000 is an option that forbids changes to it.
  VIRTUAL_ALLOCATION_TYPE: [{ name: "VIEW_ALLOCATION_TYPE", functions: /MapViewOf/, has: /^MEM_(?!PHYSICAL|WRITE_WATCH)/ }],
  NCRYPT_FLAGS: [
    { name: "NCRYPT_PROPERTY_FLAGS", functions: /^NCryptSetProperty$/, has: /_(?:SILENT|PERSIST|PERSIST_ONLY)_FLAG$/ },
    { name: "NCRYPT_SIGN_FLAGS", functions: /^NCrypt(?:SignHash|VerifySignature)$/, has: /_(?:SILENT|PAD_\w+)_FLAG$/ },
    { name: "NCRYPT_NOTIFY_FLAGS", functions: /^NCryptNotifyChangeKey$/, has: /_(?:SILENT|(?:UN)?REGISTER_NOTIFY|MACHINE_KEY)_FLAG$/ },
    { name: "NCRYPT_UNPROTECT_FLAGS", functions: /^NCryptUnprotectSecret$/, has: /_(?:SILENT_FLAG|UNPROTECT_NO_DECRYPT)$/ },
    { name: "NCRYPT_CIPHER_FLAGS", functions: /^NCrypt(?:Encrypt|Decrypt)$/, has: /_(?:SILENT|NO_PADDING|PAD_(?!PSS)\w+)_FLAG$/ },
    { name: "NCRYPT_KEY_FLAGS", functions: /./, has: /^(?!\w*(?:_PAD_|PADDING|NOTIFY|UNPROTECT))/ },
  ],
  CRYPT_KEY_FLAGS: [
    { name: "PFX_IMPORT_FLAGS", functions: /^PFXImportCertStore$/, has: /^(?:PKCS12_|CRYPT_(?:EXPORTABLE|USER_PROTECTED|MACHINE_KEYSET|USER_KEYSET)$)/ },
    { name: "CRYPT_EXPORT_FLAGS", functions: /^CryptExportKey$/, has: /^CRYPT_(?:BLOB_VER3|DESTROYKEY|OAEP|SSL2_FALLBACK|Y_ONLY)$/ },
    { name: "CRYPT_IMPORT_FLAGS", functions: /^CryptImport/, has: /^CRYPT_(?:EXPORTABLE|OAEP|NO_SALT|USER_PROTECTED|IPSEC_HMAC_KEY)$/ },
    { name: "CRYPT_GENERATE_FLAGS", functions: /./, has: /^CRYPT_(?!INITIATOR|RECIPIENT|OAEP|BLOB_VER3|DESTROYKEY|SSL2_FALLBACK|Y_ONLY|IPSEC_HMAC_KEY|MACHINE_KEYSET|USER_KEYSET)/ },
  ],
  MENU_ITEM_FLAGS: [
    { name: "NEW_MENU_ITEM_FLAGS", functions: /^AppendMenu/, has: /^MF_(?!BY|ENABLED|UNCHECKED|UNHILITE|INSERT|CHANGE|APPEND|DELETE|REMOVE|USECHECKBITMAPS|MOUSESELECT|HELP|END$)/ },
    { name: "MENU_ITEM_PLACE_FLAGS", functions: /./, has: /^MF_(?!INSERT|CHANGE|APPEND|DELETE|REMOVE|MOUSESELECT|HELP|END$)/ },
  ],
  // The same function has a keyboard or a screen, and nothing says which one. So only the numbers of one of them have a name.
  CONSOLE_MODE: [{ name: "KNOWN_CONSOLE_MODE", functions: /./, has: /^ENABLE_(?:INSERT_MODE|QUICK_EDIT_MODE|EXTENDED_FLAGS|AUTO_POSITION|VIRTUAL_TERMINAL_INPUT)$/ }],
};

export const partsOf = (name: string, constants: readonly Constant[]) => (Object.hasOwn(PARTS, name) ? PARTS[name]! : []).map((part) => ({ name: part.name, constants: constants.filter((entry) => part.has.test(entry.name)) }));

/** The enum for a parameter of this function. */
export const partFor = (functionName: string, name: string) => (Object.hasOwn(PARTS, name) ? PARTS[name]!.find((part) => part.functions.test(functionName))?.name : undefined) ?? name;

export const PARTS_OF = (name: string) => (Object.hasOwn(PARTS, name) ? PARTS[name]!.map((part) => part.name) : []);
