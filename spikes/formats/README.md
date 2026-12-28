# Spike: does the model fit PE and Mach-O?

**Question.** gander only reads ELF for x86-64. Which parts of the model stay the same with PE, Mach-O and ARM64,
and which ones only look common?

**Answer.** `Image` and the analysis fit well. Five things do not: the rules of the stack, calling conventions, imports with
their exports, the facts of the system, and the facts of the processor. The decision is in
[ADR 0023](../../docs/adr/0023-formats-systems-and-processors.md).

```sh
git switch --detach e5e5506                                # the engine that the patch is for
git apply spikes/formats/engine.patch                    # 7 small changes in the engine, only for the spike
bun spikes/formats/measure.ts uxtheme.dll names=<file>   # also: linux, no-unwind, no-rules
bun spikes/formats/describe.ts <thin Mach-O file>        # only the loader, also for ARM64
bun spikes/formats/conventions.ts <seed>                 # the conventions against clang
git checkout src && git switch formats
```

`publics.py` makes the list of names from a PDB. What other tools do is in [images](other-tools-images.md) and
[stack and conventions](other-tools-unwind.md).

## The engine on real PE files

13 DLLs of Windows, with their public PDBs. The names of the PDB are the reference.

| | |
|---|---|
| Functions of the 12 PDBs with names | 26,429, and gander missed 67 (0.25%) |
| Parts that the file names (chained unwind) | 264 in `uxtheme.dll`. gander joined 51 of them to their function |
| Where `rsp` or `rbp` is, against `.pdata` | the same in 592,673 instructions, and another place in 30,572. All of these are in epilogues |

- **The rules of `.pdata` are not true in an epilogue.** All the differences are in `pop`, `ret` and `jmp`: 2,962 of 54,467 in `uxtheme.dll`.
  Windows reads the instructions there to know where it is.
- **With the convention of Linux**, 114 functions of `uxtheme.dll` seem to take `rsi`, and 24 `rdi`. With the one of Windows, none does.
- **A real switch of MSVC has a table of bytes, and then one of distances from the base of the image.** gander does not read the first kind.
- Most jumps that gander does not resolve are checked calls (`jmp rax`, Control Flow Guard). They are not switches.
- `HPUP.exe` is .NET. gander finds 2 functions, and does not say why.
- In a driver, 213 of 4,568 functions start with bytes that are not an instruction. We did not look for the cause.

## The engine on Mach-O

`zsh` of macOS for x86-64. Its compact unwind has one rule for each function, which is only true after the prologue.
gander asks for the rule at the start of a function, gets one, and does not use its own.

| `rsp` or `rbp` in `zsh` | Known and right | Not known |
|---|---|---|
| With the rules of compact unwind | 2,702 | 120,092 |
| Without them | 118,819 | 3,975 |

So a rule must say where it is true. A rule that is only true in the body is worse than no rule.

## One description for all conventions

`conventions.ts` has one function that gives places to arguments, and a small description for each of Linux x86-64, Windows x86-64,
Linux ARM64 and Apple ARM64. For 2,000 random functions and each target, all 12,960 places are the same as in the code of clang.

It has numbers, and records of 8, 16 and 24 bytes and of two `double`. It does not have variadic functions, records with integers and floats,
vectors, `long double` or `__int128`. Results are only the hidden address for a large record.

## What did not fit in `Image`

| What | Files of the 15 PE that have it |
|---|---|
| An import that must come from the library that it names, without a version | 14 |
| An import that is found at the first call | 12 |
| An import without a name, only a number | 10 |
| An export without a name, only a number | 3 |
| An export that is in another library | 1 |
| A part of a function, and its function | 11 |
| The functions whose address the program takes (Control Flow Guard) | 13 |
| Thread variables with an index, and not a distance | 3 |

Mach-O adds: the entry is `main` itself, imports with a number to add, addresses of imports in the data, pointers that the system signs,
data inside the code with its place and size, and symbols without a size and without a kind.

## `changes` on two versions of `uDWM.dll`

`changes.ts` pairs the functions of two builds. The names that the two PDBs have once are the reference.

| Builds | Pairs without names: right, wrong, missed | With the names: right, missed | Functions that changed, with names |
|---|---|---|---|
| 26100.32230 and 26100.10253 | 4,114, 11, 336 | 4,443, 18 | 1,175, and 279 have a new check |
| 26100.10253 and 28000.3784 | 3,336, 35, 880 | 4,231, 20 | 3,586, and 686 have a new check |

The pairs are good. The list is too long to read, because these builds are far apart. With names, gander pairs by the name, so that column only shows that nothing gets in its way.

## What it does not show

- The dyld cache, kernels, UEFI and ARM64EC. No file of these was read.
- Discovery on ARM64. The decoder does not read it, so only the loader ran.
- PDB types, classes of C++, the data of exception handlers, the emulator and the debugger.
- Code of a normal MSVC project. The DLLs are from Microsoft, which builds them with its own options.
