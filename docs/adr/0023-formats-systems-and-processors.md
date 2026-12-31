# Formats, systems and processors are separate facts

gander will read PE and Mach-O, code of ARM64, and later kernels and firmware. Each of these changes a different thing, so there is no
"platform" object that has everything:

| Fact | What it decides | Why it is separate |
|---|---|---|
| **Format** | the loader, how imports are linked, where the rules of the stack are | a PE of MinGW can have DWARF |
| **System** | which names never return, how to find `main`, the types of its libraries | UEFI has PE files and no Windows |
| **Convention** | where arguments go, which registers a call keeps | UEFI uses the one of Windows, and Go has its own on all systems |
| **Processor** | the decoder, the registers, how a function starts | ARM64 is in the three formats |

The spike `spikes/formats` ran the engine of today on 13 DLLs of Windows and on programs of macOS. `Image` and the analysis stay as they are: gander found
99.7% of the functions. Its fields say what has an effect, such as "the system writes this address here", and that is true in any format. These four parts change.

## 1. An image says its system and its convention

```ts
interface Platform {
  processor: "x86-64" | "arm64";
  system: "linux" | "windows" | "macos" | "uefi" | null; // null: the file does not say it
  isKernel: boolean;
  convention: "sysv" | "windows" | "arm64" | "appleArm64"; // `Image.conventions` has the functions that are different
}
```

- It is a plain value. The rules of each system are data or a small function in the file that has the job today, such as `noReturn.ts`.
- When `system` is null, gander says so, and does not use the names of Linux. angr uses the convention of Linux when it does not know the system.
- **A guess about the compiler never decides the convention.** Ghidra does that, and a PE that looks like GCC gets the registers of Linux.

## 2. Only the convention gives places

Today `convention.ts` and `emulation/call.ts` both count registers, and `values.ts`, `behavior.ts`, `registers.ts` of the texts and others have their own lists of
registers. All of them will ask the convention:

```ts
interface Convention {
  arguments: readonly Register[];
  changedByCalls: readonly Register[];
  layout(signature: Signature): Layout; // each value with its pieces: a register, a vector register or a place on the stack
}
```

One function and a small description are enough for C on Linux and Windows for x86-64, and on Linux and Apple for ARM64. In the spike, 51,840 places are the same
as in the code of clang. For example, `f(int, double, int)` is `edi, xmm0, esi` on Linux and `ecx, xmm1, r8d` on Windows. Go keeps its own code.

## 3. A rule of the stack says where it is true

```ts
interface UnwindInfo {
  /** null: the file says nothing that is sure at this instruction. */
  frameAt(at: Address): CallFrame | null;
  /** The code with the same rules, and the function that it is a part of when the file says it. */
  entryAt(at: Address): { start: Address; size: bigint; partOf: Address | null } | null;
}
```

- Each loader gives one, in place of `CallFrames.read(bytes)`, which only reads ELF.
- `.eh_frame` is for each instruction. `.pdata` has the prologue and the body, and not the epilogue. Compact unwind only has the body. With a rule of the body used
  as if it were for the whole function, gander knew the stack in 2,702 instructions of `zsh`. Without the rule, in 118,819.
- GCC for Windows puts the same tables of exceptions behind `.pdata` as in Linux, so one reader is enough. The tables of Microsoft are others, and gander does not read them yet.
- When there is no sure rule, the engine follows the instructions, as it does now.
- `partOf` goes before the guess of `parts.ts`, which found 51 of the 264 parts that `uxtheme.dll` names.
- The return address is one more rule, because ARM64 has it in a register.

## 4. An import says where it must come from, and exports have their own list

```ts
type ImportName = { kind: "name"; name: string } | { kind: "ordinal"; ordinal: number };
type ImportSource =
  | { kind: "search"; version: { library: string; name: string } | null } // ELF: the first library that has it
  | { kind: "library"; index: number }                                    // PE and Mach-O: only this one of `Image.libraries`
  | { kind: "program" } | { kind: "weakSearch" };                         // Mach-O
interface Export { name: string | null; ordinal: number | null; target: ExportTarget; version: SymbolVersion | null }
type ExportTarget = { kind: "address" | "resolver"; at: Address } | { kind: "forward"; library: string; name: ImportName } | { kind: "noAddress" };
```

- **The engine never looks for an import by its name.** Two DLLs can export the same one, and an ordinal has none. It uses the `Import` itself. Today `findUses.ts`,
  `projectUses.ts`, `endless.ts` and `moveEdits.ts` use the name.
- The format of the image that imports decides how to link: one small function for each, over the same search for files.
- The names of the libraries, the own name of the image, and what identifies it and its debug information (a build ID, a UUID, or a GUID and age) go from `details.elf` to `Image`.

## What we do not abstract yet

We have no second real case for these, so a common form would be a guess:

- **The arithmetic of relocations.** Each loader does its own. Only the command `relocations` needs a common row.
- **Thread variables.** `ThreadData.distance` is the form of ELF for x86-64. PE uses an index, and Mach-O calls a function.
- **Handlers of exceptions, the emulator and the debugger.** Classes of C++ have two readers, one for each ABI and not for each format, because MinGW
  makes PE files with the classes of GCC. Both give the same `ClassInfo`.
- **Two processors in one image** (ARM64EC and ARM64X). gander will refuse these files and say why.
- **An image with several files** (the dyld cache). `Mapping.source` will need to say which file. That comes with the cache.
- **32 bits, and big-endian.** Nothing new may suppose that an address has 8 bytes, but we do not change the old code.

## Considered options

- **Write the PE loader first, and find the common parts later.** The loader itself was easy. But the convention of Linux gave `rsi` as an argument to 114 functions of
  `uxtheme.dll`, and each reader of `details.elf` would need an exception.
- **A class for each platform**, with methods for all of this, as in Binary Ninja. It mixes the four facts, so MinGW, UEFI and Go need exceptions.
- **A common type with the fields of all formats**, as in Rizin. Most of them are empty, and some have another meaning in each format.

## Order

The first goal is to compare two builds of `uDWM.dll` with `gander changes` and see what a patch fixed. Its public PDB has names and no types.

1. In ELF, without a change of any result: the import as its own key, then `Convention.layout`, then `UnwindInfo`. `tools/corpus` has to give the same numbers after each one.
2. PE: the loader, the convention, `.pdata`, and the switches of MSVC with a table of bytes. `Platform` comes here, because with only ELF it has one real value and nothing
   shows if its form is good. What leaves `details.elf` comes here too.
3. The names of a public PDB, and the names of MSVC: `?push_back@heap_buffer@@QEAA_NPEBX_K@Z` also says the types of the arguments.
4. `changes` puts first the functions that use a new feature flag. Microsoft often leaves the old code next to the fix, and a flag such as `Feature_116888888` chooses one.
   A fix without a flag stays in the rest of the list.
5. Classes of MSVC with their virtual functions (done), and then the types and lines of a full PDB.
6. Mach-O for x86-64, which has no new processor, and then ARM64 with the decoder. The facts of the processor are in about 30 files of the engine, and we look at them then.
