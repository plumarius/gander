# The corpus

Files of many systems and compilers, from 2003 to now, to see that gander reads the rare ones too.

```sh
bun tools/corpus/main.ts check          # compare with expected.json. The first time it downloads about 160 MB
bun tools/corpus/main.ts check made/    # only the files with this in their name
bun tools/corpus/main.ts update         # write what gander reads now. Look at the diff before you commit it
bun tools/corpus/main.ts show a.out     # the parts that the fingerprints of expected.json are made of
bun tools/corpus/main.ts gaps           # the parts of ELF and DWARF that no file has
```

`engine` hides the symbols of each program and counts how many functions gander finds again. It also does it without
`.eh_frame`, which says where most functions start and hides what the analysis cannot do. It fails when a file gets worse:

```sh
bun tools/corpus/main.ts engine         # compare with engine.json
bun tools/corpus/main.ts engine-update  # write the numbers of now
```

`wrong` counts the starts in the middle of a real function. `real` also has functions that nothing in the program uses.
`missed` counts the bytes of code that gander does not reach any more, and `extra` those that it did not take for code before.
They also work for a program that has no symbols. Code that only runs after an exception is not in `code`, because the tables that
say how to get there are the ones that we hide.

`types` compares the types that gander deduces with the debug information. For each instruction that uses memory through a
pointer, the debug information says which variable is in the register, and gander must say the same type without looking
at the local variables, and also without any debug information. It fails when a file gets worse:

```sh
bun tools/corpus/main.ts types          # compare with types.json
bun tools/corpus/main.ts types mv_0     # one file, with each type that is different
bun tools/corpus/main.ts types-update   # write the numbers of now
```

Not all the types that are different are wrong. C has casts, such as `(data_string *)du`, and a compiler can also write
a wrong place for a variable. In the copy constructor of `std::basic_streambuf`, the DWARF says that an argument is in
`rsi` for the whole function, but the code starts with `add rsi, 0x38`.

`spread` measures how far declared types go. It takes the 10 records that each program uses most, declares for each one the
function with most callers among those that take it, and hides the rest of the debug information. Then it compares the types in the other functions:

```sh
bun tools/corpus/main.ts spread         # compare with spread.json
bun tools/corpus/main.ts spread mv_0    # one file, with each type that is different
bun tools/corpus/main.ts spread-update  # write the numbers of now
```

`stack` compares where gander says that `rsp` and `rbp` are with the rules of `.eh_frame`, at each instruction of up to 1500
functions of each file. It also says after which instructions gander does not know `rsp`, and fails when the values of a function never settle. The start of a function, the
code after an exception, and the code after a loop that moves `rsp`, take their place from the same rules when these use `rsp`, so there it proves nothing:

```sh
bun tools/corpus/main.ts stack         # compare with stack.json
bun tools/corpus/main.ts stack mv_0    # one file, with each function that is different
bun tools/corpus/main.ts stack-update  # write the numbers of now
```

Some rules are wrong, and `stack` counts them apart: old versions of gcc, and the compiler of D, leave out a `push` or a `pop`.

In a program that never moves, nothing marks the pointers, and the bytes of 0x406450 are also the text `Pd@`. `texts` counts the pointers that look
like text, and keeps the texts that are also an address, such as `abc`. It fails when one of those is gone:

```sh
bun tools/corpus/main.ts texts          # compare with texts.json
bun tools/corpus/main.ts texts mv_0     # one file, with each text that is also an address
bun tools/corpus/main.ts texts-update   # write what gander shows now. Look at the diff before you commit it
```

Not all of them are real texts: gander leaves a doubtful one as text. To know the truth for a program, link it with `-Wl,--emit-relocs`, which
keeps the place of each pointer, and take those sections away before you measure.

`versions` pairs the functions of two versions of a program, as `gander changes` does, and compares with their names, which gander does not see.
`versions/pairs.json` has 20 updates of Ubuntu that fix bugs, and 6 libraries from Ubuntu 20.04 and 22.04, which have other compilers and options. It also looks
at which row of the list has each function that the update fixed. It fails when there are fewer right pairs or more wrong ones, or when a fixed function goes down:

```sh
bun tools/corpus/main.ts versions          # compare with versions.json
bun tools/corpus/main.ts versions sqlite   # one pair, with each function that has another name
bun tools/corpus/main.ts versions-update   # write the numbers of now
```

`wrong` also counts functions that the project gave another name, such as `sqlite3AppendChar`, which is now `sqlite3_str_appendchar`. All the 16 wrong ones of `sure`
are of that kind. `missed` also counts functions with the same code as others, which `gander changes` does not show.

`starts` runs what Windows runs before any function of a DLL: its callbacks, the constructors of C++ and `DllMain`. `starts/files.json` has 94 open source
libraries of PyPI and MSYS2, built with MSVC, MinGW and clang. We chose them among 778, at most two of each package and with different results, so the part
that starts here says nothing about all DLLs. It fails when one that started does not start any more:

```sh
bun tools/corpus/main.ts starts          # compare with starts.json. The first time it downloads about 100 MB
bun tools/corpus/main.ts starts webp     # some files, with what each one does
bun tools/corpus/main.ts starts-update   # write what they do now
```

`switches` compares the targets of each switch with the table that the compiler wrote. `switches/build.sh` compiles SQLite,
Lua, tcc, zlib and `odd.c`, which has rare switches, with gcc from 4.7 to 16 and clang from 3.5 to 23. It needs Linux with
Docker, and more than ten minutes. `tests/fixtures/switches` has a few of them, for `bun test`.

```sh
bash tools/corpus/switches/build.sh work          # on Linux
bun tools/corpus/main.ts switches work/out
```

It finds 6220 of the 6225 switches of 216 programs, with the same targets in the same order. `ISSUES.md` has the others.

`check` needs LLVM and lld. Set `LLVM_BIN` when LLVM is not in `/opt/homebrew/opt/llvm/bin`, and `LLD` when lld is not
`/opt/homebrew/opt/lld/bin/ld.lld`. gander never runs a file of the corpus.

- `manifest.json` has the address and the hash of each file, and why we chose it. The files go to `~/.cache/gander/corpus`.
- `tests/fixtures/corpus` has the files that we built, for what no package has. `bun test` reads them too.
- `expected.json` has what gander reads in each file. `differences` is what LLVM says and gander does not.
  The numbers do not show a wrong name or address, so each part also has a fingerprint, and `check` compares names,
  addresses and values with LLVM. For an object file, it compares the bytes with those that lld links.
  A new difference is a bug or something that you can explain.
- `ISSUES.md` has what gander does wrong or does not do yet, and what the corpus does not check.
- `tests/fixtures/logs` has logs of old and new versions of ASan, TSan, Valgrind and gdb, and of the kernel from 3.2
  to 7.3, where `crash-mod.c` crashed in a virtual machine. `bun test` reads them.
- `census/constants.json` has all the constants of ELF and DWARF, from the headers of glibc and LLVM.
  `census/explanations.json` says why some of them have no file. `gaps` fails when one has neither.

We chose the files with a census of 7860 programs, libraries and debug files. Together, the ones here have everything
that the census found: each segment, section, tag, relocation and DWARF form, each compiler, and each problem that
gander reports in a damaged file.

## Measure well

Mistakes that we made, and that gave numbers that looked good:

- **The answer was in the question.** gander looked right in 100% of the types, because it read the same variable that we
  compared with. Take away what you compare with, as `withoutLocals` does.
- **An empty truth passes.** `switches` had 774 of 774 while nobody read the tables of clang 3.5 with `-fPIC`. Look for
  programs with 0 switches. gcc 16 really has none with `-O0`.
- **Another tool can read more than you think.** Ghidra read the DWARF of the programs without symbols, and won. Take
  `debugSections` away for both.
- **A rule that removes errors can cost more.** Always count what it loses too (see issue 21).

## Add a file

Add it to `manifest.json` and run `update` with its name. `needs` has the names of its `.dwo` and `.dwp` files. When a file shows a bug, also make a small one that has the
same bug, with its source, and put it in a test. A test must not need the network.

A few systems only keep the last version of a package. When one is gone, `check` says that it did not check the file,
and does not fail.
