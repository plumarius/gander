import { basename, join } from "node:path";
import { type DebugInfo, loadImage, readDebugInfo, type SavedTables } from "../../loaders/index.ts";

/** Names that Windows turns into the one of a library, as `api-ms-win-core-file-l1-1-0.dll` into `kernelbase.dll`. */
const API_SET = /^(?:api|ext)-ms-/;
/** Every version of the C library. A program can come with its own. */
const CRT = /^(?:ucrtbased?|msvcrtd?|msvcr\d+d?|vcruntime\d+(?:_\d)?d?|crtdll)\.dll$/;
/** They have a version in their name. */
const WITH_VERSION = /^(?:xinput|d3dcompiler_)[\d_]+\.dll$/;
/** They have functions of other libraries, and the headers do not name them. */
const WITHOUT_HEADER = new Set([
  "cng.sys", "cryptbase.dll", "cryptsp.dll", "dsparse.dll", "hidparse.sys", "logoncli.dll", "msrpc.sys", "netio.sys", "netutils.dll", "samcli.dll", "shcore.dll", "srvcli.dll", "sspicli.dll", "wkscli.dll", "wsock32.dll",
  "kernelbase.dll", "combase.dll", "win32u.dll", "sechost.dll", "gdi32full.dll", "win32kfull.sys", "win32kbase.sys", "win32k.sys",
]);

let reading: Promise<DebugInfo> | undefined;

/** The functions and types of Windows, which `tools/windows-types` makes. `savedOf`: reading them takes half a second the first time. */
export function readWindows(savedOf: (bytes: Uint8Array<ArrayBuffer>) => Promise<SavedTables | null> = async () => null): Promise<DebugInfo> {
  return (reading ??= Bun.file(join(import.meta.dir, "windows-x86_64.elf")).bytes().then(async (bytes) => {
    const loaded = loadImage(bytes);
    if (loaded.kind === "unsupported") throw new Error(loaded.reason);
    return readDebugInfo(loaded.image, bytes, [], await savedOf(bytes));
  }));
}

/** Which libraries are a part of Windows. The types have the library of a function where others have its source. */
export function readSystemLibraries(types: DebugInfo): (library: string) => boolean {
  let known: Set<string> | undefined;
  const hasFunctions = (name: string) => (known ??= new Set(types.functions.map(({ declared }) => basename(declared!.file)))).has(name);
  return (library) => {
    const name = library.toLowerCase();
    return WITHOUT_HEADER.has(name) || API_SET.test(name) || WITH_VERSION.test(name) || CRT.test(name) || hasFunctions(name);
  };
}
