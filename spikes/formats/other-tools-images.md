# Image model, linking and platform: what other tools do

How to read this:
- `[S]` = I read it in source. `[I]` = my inference, or knowledge that is not in the source I read.
- Paths are relative to the folder with the sources of the other tools. Paths that start with `gander:` are in `src`.
- Ghidra short names: `OP/` = `ghidra/Ghidra/Features/Base/src/main/java/ghidra/app/util/opinion/`, `X86/` = `ghidra/Ghidra/Processors/x86/data/languages/`.
- The Ghidra checkout is partial. I downloaded the never-returning lists from GitHub at the same commit (c5dfd33) into a folder that is not in the repo. I did not read the analyzers that use them.
- Rizin's and Binary Ninja's checkouts are also partial (no Rizin type data, no Binary Ninja core).

## Short answer

1. Keep the image a plain set of facts named by their EFFECT ("the system writes the address of X here"), not by a format. gander does this already in `pointers`, `choices` and `copies`. It is the best part of the model.
2. Imports, exports and "how a library is found" need new types now. The ELF ones do not stretch to PE or Mach-O.
3. Use a small platform value: processor, system and default ABI. The compiler is not in it.
4. Do not make a common relocation type for the analysis. Only the list that the user reads needs one.

## 1. Common fields and format fields

What the good designs share `[S]`:
- `object` has one trait for all formats (`object/src/read/traits.rs:16-334`). Common: architecture, segments, sections, symbols, imports, exports, entry. Format parts stay in enums next to the common value: `ImportFlags` (`object/src/read/mod.rs:497`), `ExportFlags` (`mod.rs:887`), `RelocationFlags` (`common.rs:784`).
- LIEF has a thin abstract layer (`lief/include/LIEF/Abstract/Binary.hpp:49`) and complete classes for each format.
- goblin has no common layer. It has an enum of formats (`goblin/src/lib.rs:290`).

Where a "common" field is a lie:

| Field | What happens | Evidence |
|---|---|---|
| LIEF `Function.address` of an import | The doc says it is probably 0. PE puts the RVA of the IAT slot there. | `Abstract/Function.hpp:53,97`; `lief/src/PE/Binary.cpp:995` |
| LIEF `Function.address` of an export | ELF gives the symbol value. PE gives an RVA, without the image base. | `src/ELF/Binary.cpp:163`; `src/PE/Binary.cpp:977`; `PE/ExportEntry.hpp:94` |
| LIEF imported "functions" | ELF keeps only symbols of type FUNC. Mach-O returns every imported symbol, data too. PE drops exports without a name, and delay imports by ordinal. | `ELF/Binary.cpp:171`; `MachO/Binary.cpp:250`; `PE/Binary.cpp:976,1004` |
| LIEF `Relocation` | Only address and size are common. | `Abstract/Relocation.hpp:91` |
| `object` `entry()` | The trait promises a virtual address. For `LC_MAIN`, Mach-O returns `entryoff`, which is a file offset. | `traits.rs:329`; `read/macho/file.rs:524` |
| `object` `dynamic_symbols`, `dynamic_relocations` | "Only ELF has" them. The others return nothing. | `traits.rs:225-243` |
| `object` `relative_address_base` | Not zero only for PE. | `traits.rs:324` |
| Rizin `reloc.type` | It is an enum of widths (8 to 64), but PE stores its native type number there. The size function switches on it. | `rz_bin.h:178`; `bin_pe.inc:655`; `bobj.c:53` |
| Rizin `reloc.symbol` | PE makes a false symbol "just so we can have a name". | `bin_pe.inc:658` |
| Binary Ninja and goblin `ordinal` of a PE import by name | They store the HINT there. It is not the ordinal of the import. | `binaryninja-api/view/pe/peview.cpp:1773,1782`; `goblin/src/pe/import.rs:541` |
| CLE `Symbol` for Mach-O | "Most stock functionality ... WILL NOT WORK PROPERLY". `is_function` is always false for the new binds. | `cle/cle/backends/macho/symbol.py:303,321` |
| CLE PE segments | "sections and segments have the same meaning". | `cle/cle/backends/pe/pe.py:108` |

The pattern `[I]`: a field fails when it carries the name of a mechanism (dynamic symbol, relocation type, ordinal) or a number without its unit (RVA, offset, address). An empty list is honest when its name is an effect. `copies = []` for PE is simply true.

gander fields that will become lies `[S]` for the code, `[I]` for the prediction:
- `ImportLibrary.named` (`gander:loaders/image/import.ts:3`). In ELF it comes from the version table and is only a hint: `LinkScope.link` says "whatever library the file names" (`gander:engine/project/linkScope.ts:75`). In PE and Mach-O the library is an order. It also requires a `version`, which PE does not have.
- `ImageSymbol.table = "dynamic"` is how `Exports` finds the exports (`gander:engine/project/exports.ts:12`). A PE export can have no name, and can be a forwarder without an address.
- `ThreadData.distance` (`gander:loaders/image/threadData.ts`) is the ELF x86-64 layout. PE uses an index and an array for each thread. Mach-O uses descriptors with a function to call (`object/src/read/mod.rs:812`). ELF ARM64 has the variables on the other side of the thread register.
- `DebugSection.name` promises the standard name. `object` must translate for this: `.debug_str_offsets` is `__debug_str_offs` in Mach-O (`traits.rs:141-151`). Long PE section names are references to a string table (`cle/.../pe.py:34`).
- An import has slots but no addend (`gander:loaders/elf/imports.ts:56-67` drops the one of ELF). Mach-O binds have one too.
- `Mapping.source` lost the `SourceId` of the design document. That is fine until the dyld cache.

## 2. Imports and exports in other tools

The best model is `object` `[S]`:
- Import = library + (name OR ordinal) + weak + format flags (`mod.rs:440`, `NameOrOrdinal` at `mod.rs:989`). Delay-load is a PE flag (`mod.rs:534`). The special Mach-O libraries are lost in `library`, which is empty, and are only in the flags (`mod.rs:466-470`).
- Export = (name OR ordinal) + target. The target is one of: address, absolute value, thread offset, thread descriptor, resolver with a stub, re-export of (library, name or ordinal) (`mod.rs:789-845`).
- It does not give the slot of an import. gander needs slots, so its `Import` must stay richer.

Case by case:

| Case | How it is represented | Evidence `[S]` |
|---|---|---|
| By ordinal | Text in a name: CLE `ordinal.5.ws2_32.dll`, Rizin `Ordinal_5`, goblin `ORDINAL 5`. A real type: `object`. | `cle pe.py:379`; `rizin/librz/bin/format/pe/pe_imports.c:97`; `goblin import.rs:545` |
| Ordinal to name | A table for each DLL. LIEF has some built in. Ghidra has `.exports` files and warns when the version does not match. Binary Ninja keeps ordinals inside the type library. | `lief/src/PE/utils.cpp:282`; `OP/AbstractOrdinalSupportLoader.java:262-303`; `peview.cpp:1697` |
| Export with name and ordinal | One record with both, name optional. | `object/src/read/pe/export.rs:82`; `cle pe.py:452-467` |
| Forwarder | Target (library, name or #ordinal). `object` splits at the LAST dot. Ghidra, CLE and goblin split at the first, so a DLL name with a dot breaks. | `pe/export.rs:325-340`; `OP/PeLoader.java:561`; `cle pe/symbol.py:36`; `goblin/src/pe/export.rs:227` |
| Delay-load | CLE binds it like a normal import, but leaves the DLL out of the dependencies. The slot first points at a thunk in the program. Ghidra also makes a function `DelayLoad_X` at that thunk. | `cle pe.py:139,404-414`; `OP/PeLoader.java:494-500` |
| Two-level library | A 1-based number of a load command. 0 and negative are self, main program, flat search and weak search. | `object/src/macho.rs:2964-2994` |
| Bind addend, pointer signing | In the fixup, not in the import. | `object/src/read/macho/fixup.rs:451-515` |
| Old and new Mach-O | Three sources: chained fixups, bind opcodes, symbol table. The first that exists wins. | `object/src/read/macho/import.rs:145-165` |
| Re-export of one symbol | Library plus an optional new name. | `goblin/src/mach/exports.rs:59-75` |
| Re-export of a whole library | A load command. Ghidra COPIES all the exports of the other library into this program. | `OP/MachoLoader.java:612-666` |
| API set | Binary Ninja reads `apisetschema.dll` and adds other names to the type library of the host. angr's unpacker uses a table, and guesses only without one. | `binaryninja-api/plugins/bntl_utils/src/process.rs:935-980`; `angr/angr/analyses/unpacker/emulation/environment.py:990-1020` |
| tbd | Only read by a tool of Binary Ninja, to make type libraries. No loader here uses it. | `process.rs:1040-1060` |

A real trap: a name is not a unique key for an import.
- CLE keeps `imports[name]` (`cle/cle/backends/relocation.py:43`), and Binary Ninja maps a function name to one library (`peview.cpp:1786`). Two DLLs with the same name or ordinal collide. CLE added the DLL to the text of an ordinal for that reason `[I]`.
- gander also looks up imports by name: `engine/uses/findUses.ts:45`, `engine/project/projectUses.ts:98`, `engine/discovery/endless.ts:61`, `engine/versions/moveEdits.ts:45` `[S]`. With an ordinal there is no name at all. Fix this before PE: the key must be the `Import` itself or its place in the list.

Mach-O names have one extra `_` in front (`_malloc` in the file is `malloc` in C). gander's never-returning list has both `exit` and `_exit` (`gander:engine/discovery/noReturn.ts:3`), so the loader must remove exactly one. Ghidra removes all of them from both sides (headers of the list files). The file name must stay for linking; the C name is for rules and types.

## 3. Who resolves an import

- CLE `[S]`: the RELOCATION class owns the rule, and each format overrides one method.
  - Base = global search in order, with weak second (`cle/cle/backends/relocation.py:53-103`).
  - PE = keep only the named library, then the same search, then follow the forwarder (`pe/relocation/pereloc.py:23-40`).
  - Mach-O = compare the base name of the library (`macho/binding.py:515-534`). Flat search is "cannot handle" (`macho/symbol.py:286`). Weak binds are skipped (`macho/macho.py:551`).
  - `resolvewith` moved to the common class but only PE uses it.
- Ghidra `[S]`: it links a library NAME to a program, in a common loader class (`OP/AbstractLibrarySupportLoader.java:229`). Each format gives a name comparison: exact by default, without case and folders for PE (`OP/PeLoader.java:218`), without `Versions/X/` for Mach-O (`OP/MachoLoader.java:349`). An external place is (library name, label, address) (`.../program/model/symbol/ExternalLocation.java:27-30`). Mach-O first puts every symbol in the library `<EXTERNAL>` and corrects it later by symbol name (`OP/MachoProgramBuilder.java:1816-1843`).
- Binary Ninja `[S]`: `ExternalLocation` = source symbol + optional library + target address OR target symbol. The library has an optional file (`python/externallibrary.py:58,100-176`). The user or a plugin fills it.
- `object`, goblin, LIEF and Rizin do not resolve across files `[I]` (I found no such code).

Two bugs to avoid `[S]`:
- Ghidra leaves out of the Mach-O list any library with the same name as the program, and also adds sub-library commands to it. The list is then used with the library number, so the numbers can move (`MachoProgramBuilder.java:1276-1297` and `1828-1834`). That it goes wrong in practice is `[I]`. Keep a list with one entry for each load command that dyld counts.
- CLE cannot follow a forwarder by ordinal. It asks for `#12`, and `get_symbol` only knows `ordinal.12` (`pe/symbol.py:36-40`, `pe.py:247`).

For gander: one rule for each format, as three small functions over a shared file finder. The rule belongs to the format of the IMPORTING image, not to the platform. A UEFI program has no imports `[I]`, so its rule never runs.

## 4. Format, system, compiler, processor

| Tool | Key | What it selects |
|---|---|---|
| Ghidra | (loader, machine, compiler guess) -> (language, compiler spec): `X86/x86.opinion:3-95`, `OP/PeLoader.java:87-92` | Default convention |
| Ghidra never-returning | (format name, compiler) -> file of names: `noReturnFunctionConstraints.xml` | Names |
| Binary Ninja | Platform = system + processor, such as `windows-x86_64`: `python/platform.py:77-100` | Convention, system calls, types, type libraries, clang target (`platform_windows.cpp:64-80`) |
| angr | (processor, system name, language): `angr/angr/calling_conventions.py:3784-3826` | Convention |
| angr never-returning, prototypes | By LIBRARY: `procedures/definitions/__init__.py:158,451`; `parse_win32json.py:2576-2592` | Names, types |
| CLE | A string `os` made by each backend | Which SimOS |

What we learn from the mixed cases:
- **MinGW PE.** Ghidra guesses GCC from the DOS stub, a `.bss` section and so on (`PeLoader.java:945-1080`), and maps it to the compiler spec `gcc` (`x86.opinion:10-12`, `x86.ldefs:96`). That spec has the System V registers RDI, RSI as default (`x86-64-gcc.cspec:35-78`), and `MSABI` is only a second one (line 130) `[S]`. MinGW code uses the Windows registers, so the default is wrong unless something outside this checkout corrects it `[I]`. **The compiler must never select the ABI.** Debug information is also separate: `object` looks for `.debug_info` in PE too (`read/pe/file.rs:403`). So read DWARF by section, and PDB by reference, in any format.
- **UEFI PE.** Decided by the subsystem 10 to 13. Its own platform with the convention `win64` (`platform/efi/platform_efi.cpp:146,155-164`; `cle pe.py:37-62`; angr `calling_conventions.py:3637`). So the system and the ABI are two different facts.
- **Windows drivers.** Subsystem 1 gives `windows-kernel` with the same convention and other type libraries (`platform_windows_kernel.cpp:64-90`). Ghidra uses one name list for all of PE, with `KeBugCheck` and `ExitProcess` together. That is fine, because the names do not collide.
- **Mach-O.** The platform is in `LC_BUILD_VERSION`, and macOS is the default (`view/macho/machoview.cpp:3936-3966`). angr sets the system to "macos" (`macho.py:121`) but has no entry for it (`simos/__init__.py:30-43`), so a null name becomes "Linux" (`calling_conventions.py:3803`) `[S]`. The Apple ARM64 convention is different, so a silent default gives wrong arguments. Binary Ninja has its own `apple-arm64` (`platform_mac.cpp:138`).
- **Kernel extensions.** Binary Ninja selects `mac-kernel` only for its kernel cache view (`platform_mac_kernel.cpp:287-343`), so a separate kext gets the user platform `[I]`. `MH_KEXT_BUNDLE` and `MH_FILESET` say it clearly; use them.
- **ELF without a system mark.** OS/ABI 0 is ambiguous. Binary Ninja then looks at the FreeBSD note and the interpreter, and falls back to Linux (`elfview.cpp:3091-3162`). angr sends all OS/ABI values except FreeBSD to Linux (`simos/__init__.py:30-35`).
- **.NET.** angr warns and turns off guesses in the code (`cfg_fast.py:456-468`). Ghidra makes it a compiler, `cli`. It is really a statement: "this code is not for the processor".
- **Fat Mach-O.** A container with several images. Ghidra gives one load spec for each (`MachoLoader.java:67-107`); CLE takes an option with the processor (`universal2.py:61`). gander's ADR has the same idea.
- **ARM64EC and ARM64X.** `object` has a sub-architecture for the first and gives `Unknown` for ARM64X (`read/pe/file.rs:229-244`). LIEF gives a second, nested PE after it applies the dynamic relocations (`PE/Binary.hpp:897-920`). Ghidra reads the table of code ranges (`bin/format/pe/chpe/ImageArm64ecMetadata.java`). The processor is then a fact of a RANGE. Binary Ninja puts a platform on each function, and asks for it by address for ARM and Thumb (`peview.cpp:752,1952`).

The choice for never-returning names and types `[I]`: use the library of the import first (as angr and Binary Ninja do), then the names that nobody else can use. gander already does this for glibc (`gander:engine/signatures/libc.ts`). Language names (Rust, Go, C++) do not depend on the format; `noReturn.ts` already treats them so.

## 5. Identity and debug files

- `object` keeps five separate functions and no common type: Mach-O UUID, build ID, `.gnu_debuglink` (name + CRC), `.gnu_debugaltlink` (name + build ID), PDB (GUID + age + path) (`traits.rs:294-322`, `mod.rs:1052`) `[S]`.
- CLE makes one text for the symbol server, GUID + age in hexadecimal, and uses the time stamp for old PDB 2.0 (`pe/symbolserver.py:23-105`) `[S]`.
- Rizin has `guid` + `debug_file_name` for PE, and puts the dyld cache UUID in the same `guid` (`rz_bin.h:275`, `bin_dyldcache.c:122`) `[S]`.
- PE also has a "repro" hash, which is not a debug file key (`lief/.../debug/Repro.hpp`) `[S]`.
- An image can have several of these at once, so use a list. Two facts are different `[I]`: "which build is this file", used by crash logs, and "which debug file belongs to it". They are the same value in ELF and Mach-O. In Windows, a crash dump names an EXE by its time stamp and size, and the PDB by GUID and age.

## 6. Relocations

- `object`: kind + encoding + size + target + addend + "the addend is in the bytes" + native flags (`mod.rs:1093-1102`). It is made for object files. For PE and Mach-O images it returns none (`pe/file.rs:334`, `macho/file.rs:500`), and has separate types for base relocations and fixups `[S]`.
- Binary Ninja: a struct of 19 fields where `ELFCopy` and `ELFJumpSlot` are kinds of the common enum (`binaryninjacore.h:2066-2098`) `[S]`.
- Rizin: a symbolic base (S, GOT, B, L) + addend + target address (`rz_bin.h:753-788`) `[S]`.
- Ghidra: records PE relocations as `SKIPPED`, because it loads at the preferred address (`PeLoader.java:332-357`). Rizin does the same (`bin_pe.inc:624-626`) `[S]`.
- PE relocation numbers depend on the processor (`bin_pe.inc:544-612`), as ELF ones do `[S]`.

For gander: the analysis reads effects (`pointers`, slots, `choices`, `threadSlots`). The three relocation tables stay in the details. The commands that show relocations need one row type, which each loader makes when asked.

## 7. Copy and avoid

Copy: load specs with candidates (Ghidra); name-or-ordinal and the export target union (`object`); type libraries found by library name + platform, with alternate names for API sets (Binary Ninja); platform recognition from facts of the file, with an option for the user to override it (`peview.cpp:709-718`); "requires a processor from the user" for raw files (`OP/LoadSpec.java:50-54`).

Avoid: text for ordinals; a null system that becomes Linux; the compiler as key of the ABI; copying re-exports into each image; a map of imports by name; RVA in a field called address; a platform recognizer that depends on the view and not on the file; one info struct with all the fields of all formats (Rizin `RzBinInfo`, `rz_bin.h:262-303`).

## Proposed types

```ts
// ---- loaders/image: only facts ----
type ImportName = { kind: "name"; name: string } | { kind: "ordinal"; ordinal: number };

/** What the FILE says about where to look. */
type ImportSource =
  | { kind: "search"; version: { library: string; name: string } | null }  // ELF, flat Mach-O. `library` is only a hint
  | { kind: "library"; index: number }     // in `Image.libraries`. It must be this one, or what it re-exports
  | { kind: "program" }                    // Mach-O: the main program
  | { kind: "weakSearch" };                // Mach-O: one definition for all the images

interface Import {
  id: ImportName;                          // as in the file, for linking
  sourceName: string | null;               // to show. null: an ordinal that nobody named yet
  symbolName: string | null;               // the C or mangled name, for rules and types: `malloc` for `_malloc` of Mach-O
  kind: "function" | "data" | "unknown";
  optional: boolean;
  from: ImportSource;
  slots: readonly { at: Address; addend: bigint }[];
}

/** One for each reference of the file, in its order, because Mach-O counts in it. */
interface LibraryReference { name: string; when: "start" | "firstUse"; optional: boolean; reexported: boolean }

type ExportTarget =
  | { kind: "address"; at: Address }
  | { kind: "resolver"; at: Address }                     // IFUNC, resolver of Mach-O
  | { kind: "forward"; library: string; id: ImportName }  // a name, because a PE forwarder is not in the import table
  | { kind: "noAddress" };                                // thread variable, absolute value
interface Export { name: string | null; ordinal: number | null; target: ExportTarget; version: SymbolVersion | null }

type Identity =                                           // a list in the image
  | { kind: "buildId" | "uuid"; id: string }
  | { kind: "pdb"; id: string; age: number; path: string };  // the GUID, or the time stamp of PDB 2.0

interface Platform {
  architecture: "x86-64" | "arm64";
  system: "linux" | "windows" | "macos" | "uefi" | null;  // null: the file does not say. Never treat it as Linux in silence
  isKernel: boolean;
  abi: "sysv" | "windows" | "apple" | "aapcs";             // the default. `conventions` has the functions that differ
}

interface Image {
  platform: Platform;              // in place of `architecture`
  base: Address;                   // what RVAs and `module+0x10` count from
  installName: string | null;      // soname, install name, DLL name
  libraries: readonly LibraryReference[];
  imports: readonly Import[];
  exports: readonly Export[];
  identities: readonly Identity[];
  // mappings, sections, symbols, functionHints, codeExtents, pointers, choices, copies, constructors,
  // sealed, debugSections, coverage, diagnostics: as today. Every address is absolute, at the preferred base.
  details: FormatDetails;          // adds pe, macho. Keeps interpreter, subsystem, rpath, raw relocations, thread layout
}

// ---- engine/project: how to link. One object for each format ----
interface LinkRule {
  /** The names of files that can be the library: `KERNEL32.dll` -> `kernel32.dll`, API set -> its host. */
  fileNames(library: string, importing: Image): readonly string[];
  /** Asks the scope for libraries. It follows forwarders and re-exports, with a limit for circles. */
  link(imported: Import, importing: Image, scope: Scope): ImportLink;
}

// ---- only for `gander relocations`, made by the loader when asked ----
interface RelocationRow { at: Address; size: number | null; type: string; symbol: string | null; addend: bigint | null; to: Address | null }
```

What each one cannot express:
- **Import**: TWO different versions of one name in ELF are two imports (this works). Pointer signing of arm64e (keep it in details). The thunk of a delay import (a function hint plus a pointer covers it).
- **Export**: a Mach-O resolver also has a stub address. The value of an absolute symbol. The offset of a thread variable: `otherSymbols` in the ELF details has it.
- **LibraryReference**: upward and lazy Mach-O libraries as separate kinds, `@rpath` lists, side-by-side manifests, `dlopen` and `LoadLibrary`.
- **LinkRule**: `LD_PRELOAD`, symbols that another program replaces, `-Bsymbolic`, API sets that change with the importing DLL. An image in the dyld cache: its slots are already resolved to addresses in other images `[I]`. That needs "which image has this address", not a name search.
- **Platform**: ARM64EC (two processors in one file), Thumb, 32-bit and big-endian code, iOS against macOS, `ms_abi` functions in ELF (these go to `conventions`), .NET, drivers against programs beyond a flag, the version of the system or SDK.
- **Identity**: `.gnu_debuglink` (name and CRC), split DWARF, the time stamp + size that Windows uses for the EXE itself.
- **base**: a kernel file set or a dyld cache has one base for each image in it, so each must be its own `Image`.

## Do NOT abstract yet

1. Relocation arithmetic. Each loader applies its own.
2. A `Compiler` or `Toolchain` type. Use a local fact when a rule needs it, such as "it has the Go table".
3. A `Platform` class with methods and registration. A value plus some `switch` is enough for three systems.
4. Thread variables. Move the ELF layout to the details, or mark it as ELF, and design the common part with a real PE and Mach-O in hand.
5. A processor for each range or function. Refuse ARM64EC and ARM64X with a clear message. Do not write new code that reads the processor from a global.
6. Many sources of bytes in a mapping. `LoadResult.bytes` hides it now. Return to `SourceId` with the dyld cache.
7. Raw firmware and kernels. They need only: the user gives the processor and base, `system: null`, no imports.
8. Type libraries. Start with a lookup by library name for one Windows library, like `findLibcImports`.
9. API sets and tbd files: hide both behind `LinkRule.fileNames`, and add them after plain named libraries work.

## Order that I recommend `[I]`

1. Stop using the name as the key of an import. 2. Add `exports`, `libraries`, `installName` and `identities`, and move `LinkScope`, `Exports`, `LibraryFiles` and `LoadedProgram` off `details.elf`. 3. Split the ELF rule out of `LinkScope` as the first `LinkRule`. 4. Add `platform`, and replace the fixed registers in `programStart.ts:8-12` and the `-target` in `compiler.ts:8`. 5. Write the PE loader as the test of these types, before Mach-O. ELF must give the same output after steps 1 to 4.
