# Types in C are read by a compiler

The user and the agents declare types in C, and gander runs a compiler to read them. The compiler writes an object file
with DWARF, and the loader that reads the debug information of any program reads it too. So gander has no parser of C, and
a declared type is the same kind of type as all the others.

```sh
gander declare ./a.out "struct conn { int fd; char *buf; };"
gander declare ./a.out 0x401a20 "int parse(struct conn *c)"
```

## Rules

- **`zig cc` is the default**, because it brings the headers of libc for Linux on any system. `GANDER_CC` names another
  clang. It must be a clang, because its syntax tree says where each declaration of a text starts and ends.
  It needs zig 0.13 or clang 18, which are the first ones with `-std=gnu23`. gander does not download zig. When it is missing or too old, the error has the command that installs it.
- **The text in C is what the user wrote, and it stays.** The object file is kept next to it, in the file of the user
  ([ADR 0007](0007-user-edits-apart-from-analysis.md)). Only a new declaration needs the compiler, so a computer without
  it still shows the declared types.
- **All the declarations are compiled together**, and nothing is written when they do not compile. The user sees the
  errors of the compiler.
- **A function is compiled with an empty body**, because a compiler does not describe one that is only announced. Its name there is its
  address, such as `gander_401a20`, so two functions can have the same name.
- **A header gives types and functions.** `gander include app openssl/ssl.h -I ~/openssl/include` gives a signature to each import
  and to each symbol of the program that has the name of a function of the header, and those types go on to the other
  functions. Only the name decides, so the version of the header can be another one. A name that several functions of the program
  have gets nothing. A function that somebody names later, such as `sub_425ae0` as `inflate`, gets the signature at once. When an agent gave
  the name, the signature counts as something that the agent said. For libc, the types that gander has count more.
- **All the functions of a header get a body too**, so a new name does not need the compiler. OpenSSL takes 2 seconds once, and 2 MB. It is done with `typeof`, because `void (*)(int)` has its name in the middle:

  ```c
  __typeof__((device_open)(*(__typeof__(const char *) *)0)) header_device_open(__typeof__(const char *) path) { for (;;); }
  ```

  When one does not compile, for example because its parameter has the name of a macro, only that one is left out.
- **The folders and the macros of a header stay with it**, in a comment: `#include <pcre2.h> // -I "/usr/include" -D "PCRE2_CODE_UNIT_WIDTH=8"`.
  So one undo takes all of it back. The folders are searched after the headers of libc, because `/usr/include` can have another libc.
- **Each type says its file and line**, from `DW_AT_decl_file`, also the types of the program itself. `gander types` shows it.
- **To name a member changes the text of the user**, at the place that the syntax tree gives, so comments and the rest stay.
  Bytes that nobody knows are written as such, with their offset, and get smaller with each new member:

  ```
  gander field app conn 0x10 "long used"    struct conn { char _0[16]; long used; }
  gander field app conn 0 "int fd"          struct conn { int fd; char _4[12]; long used; }
  gander field app conn 0x10 size           struct conn { int fd; char _4[12]; long size; }
  ```

  Nothing is written when another member would move, or when the new one would not be at its offset. A struct that is only
  announced, also in a header, starts with its first member.
- **Only `#include` is kept from the preprocessor.** A `#define` in a text is an error.

## Considered options

- **Our own parser of C**: small for `struct conn { int fd; }`, and very large for the headers of a real library.
- **libclang**: a large library for each system. IDA has one inside. We run a program that the user already has or can install.
- **Tree-sitter**: it gives a syntax tree, but no sizes, offsets or macros.

## Consequences

- A text in C can include any file that the user can read, so a declaration of an agent can too. The compiler does not run
  what it compiles.
- gander keeps the object file and not the headers. When a header is gone, its types are still there, but a new declaration
  needs it again.
- The types are the ones of Linux x86-64. Windows needs another target.
