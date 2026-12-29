/**
 * Makes the types of Windows: `bun tools/windows-types/build.ts <file to write>`, with zig 0.17. README.md says where they come from.
 *
 * It writes an empty body for each function and compiles that with debug information, as `tools/libc-types` does.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Body, readBodies, run } from "../libc-types/bodies.ts";
import { Declarations } from "./declarations.ts";
import { Metadata } from "./metadata.ts";
import { enumsForHeaders, HEADER_ENUMS, withEnums } from "./namedConstants.ts";
import { renamed } from "./renamed.ts";
import { toElf } from "./toElf.ts";
import { CWriter } from "./writeC.ts";

const COMMIT = "1d34301d3729797e2b567aa7f82098c934694bad";
/** The first one that has a name decides it. The newest one has the names of C, such as DWORD, and the other two have more functions. */
const FILES = [
  ["libs/default/Windows.Win32.winmd", "45991212653f01f1c0d8e75fd602721858fe5beb087f9ab0cb2cc87d11f22a8e"],
  ["tools/package/compat/Windows.Win32.winmd", "97d24cf1a9dc3e50782bbf1dba0952bf6a025fa583d8b3ae6c5ef713b463c869"],
  ["tools/package/compat/Windows.Wdk.winmd", "54b8e48866b0a7e066981b63bb6f82fc6947fe8c57e2b5cb4513b1537aa836c2"],
] as const;
const PHNT = "53fbbdc5b5d2b08761db1c7b26bfa8c820924356";
// Without its own printf, that MinGW-w64 uses in place of the one of Windows.
const TARGET = ["-target", "x86_64-windows-gnu", "-w", "-std=gnu23", "-D__USE_MINGW_ANSI_STDIO=0"];
const FLAGS = [...TARGET, "-O0", "-g", "-gdwarf-4", "-fno-builtin", "-fno-sanitize=all", "-fno-asynchronous-unwind-tables", "-fno-stack-protector"];

/**
 * `_freea` has a body also with another name, clang and the header do not agree about `_getdllprocaddr`, `c_assert` is a check of the headers,
 * the code of the function with a long name reads three arguments and phnt gives it one, `wcstok` has two parameters in msvcrt.dll and three in
 * ucrtbase.dll, crt.h has the other two of `wchar_t`, and Windows does not have the others.
 */
const LEFT_OUT = new Set(["_freea", "NtUserSetAdditionalForegroundBoostProcesses", "_getdllprocaddr", "c_assert", "swprintf", "tdelete", "tfind", "tsearch", "twalk", "vswprintf", "wcstok"]);

const output = process.argv[2]!;
const headers = join(import.meta.dir, "headers");
const folder = await mkdtemp(join(tmpdir(), "windows-types-"));
try {
  const phnt = join(folder, "phnt");
  const [files] = await Promise.all([Promise.all(FILES.map(([path, hash]) => download(path, hash))), run("git", "init", "-q", phnt).then(async () => {
    await run("git", "-C", phnt, "fetch", "-q", "--depth", "1", "https://github.com/winsiderss/phnt", PHNT);
    await run("git", "-C", phnt, "checkout", "-q", "FETCH_HEAD");
  })]);
  const zig = /lib_dir = "(.*)"/.exec(await Bun.$`zig env`.text())![1]!;
  // `library`: which one has the functions, for those that no other source names.
  const sources = [
    { name: "crt", library: "ucrtbase.dll", folders: [] },
    { name: "native", library: "ntdll.dll", folders: [join(headers, "empty"), phnt] },
    { name: "kernel", library: "ntoskrnl.exe", folders: [join(zig, "libc/include/any-windows-any/ddk")] },
  ].map((source) => ({ ...source, header: join(headers, `${source.name}.h`), flags: source.folders.flatMap((each) => ["-fms-extensions", "-I", each]) }));

  const writer = new CWriter(files.map((file) => new Declarations(new Metadata(file))));
  const [text, ...bodies] = await Promise.all([Promise.resolve().then(() => writer.write()), ...sources.map(({ header, flags }) => readBodies(header, [...TARGET, ...flags], true))]);
  for (const problem of writer.problems) console.log(problem);
  await Bun.write(join(folder, "windows.c"), text);
  const known = new Set([...writer.functions, ...LEFT_OUT]);
  // The result has no folder of this computer.
  const flags = [...FLAGS, "-fdebug-compilation-dir=/windows", ...[folder, headers, zig, process.cwd()].map((each) => `-ffile-prefix-map=${each}=/windows`)];
  const compile = (name: string, ...more: string[]) => run("zig", "cc", ...flags, ...more, "-c", join(folder, `${name}.c`), "-o", join(folder, `${name}.obj`));
  const jobs = [compile("windows", "-fno-eliminate-unused-debug-types")];
  for (const [i, { name, library, header, flags }] of sources.entries()) {
    const { functions, inlined } = bodies[i]!;
    // No library exports the parts of COM with `_Proxy`. Outside of the ones of C, a name with `_` is one instruction, such as `_mm_add_ps`.
    const fresh = functions.filter((each) => !known.has(each.name) && !/_(?:Proxy|Stub)$/.test(each.name) && (name === "crt" || (inlined.has(each.name) ? /^[A-Z]/ : /^[A-Za-z]/).test(each.name)));
    for (const each of fresh) known.add(each.name);
    // With its own name, clang gives it the result that the header declares, and not the enum.
    const keepsName = (each: Body) => name === "crt" && (each.symbol === each.name || inlined.has(each.name));
    // A function with a body in the headers has another name there.
    const hidden = fresh.filter((each) => inlined.has(each.name)).map((each) => each.name);
    await Bun.write(join(folder, `${name}.c`), [
      ...hidden.map((each) => `#define ${each} hidden_${each}`), `#include "${header}"`, ...hidden.map((each) => `#undef ${each}`),
      name === "crt" ? "" : enumsForHeaders(new Map(HEADER_ENUMS.map((each) => [each, writer.enums.get(each)!]))),
      // What clang calls it in the functions that it knows, such as strlen.
      "typedef size_t __size_t;", "#pragma clang diagnostic ignored \"-Weverything\"", ...fresh.map((each) => withEnums(each.name, each.write(keepsName(each) ? each.name : renamed(each.name))).replace("\n", `\n#line 1 "${library}"\n`)), "",
    ].join("\n"));
    jobs.push(compile(name, ...flags));
    console.log(`${name}: ${fresh.length} functions`);
  }
  await Promise.all(jobs);
  const dll = join(folder, "types.dll");
  await run("zig", "lld-link", "/dll", "/noentry", "/debug:dwarf", "/force:unresolved", `/out:${dll}`, ...["windows", ...sources.map(({ name }) => name)].map((name) => join(folder, `${name}.obj`)));
  await Bun.write(output, toElf(Buffer.from(await Bun.file(dll).arrayBuffer())));
  console.log(`windows: ${writer.functions.size} functions. ${Bun.file(output).size} bytes`);
} finally {
  await rm(folder, { recursive: true });
}

async function download(path: string, hash: string): Promise<Buffer> {
  const response = await fetch(`https://raw.githubusercontent.com/microsoft/windows-rs/${COMMIT}/crates/${path}`);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const found = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (found !== hash) throw new Error(`${path} has the hash ${found}`);
  return bytes;
}
