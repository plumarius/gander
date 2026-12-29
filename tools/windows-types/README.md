# The types of Windows

`src/engine/signatures/windows-x86_64.elf` has the functions and the types of Windows for x86-64, as debug information. gander reads it with the
same code as any program with DWARF, and uses it for the imports of a program for Windows:

```
call     CreateFileW      ->      (arg1, GENERIC_READ, FILE_SHARE_READ, 0, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, 0)
```

To make it again, with zig 0.17 and git:

```sh
bun tools/windows-types/build.ts src/engine/signatures/windows-x86_64.elf
```

It downloads the sources at a fixed commit, writes them in C with an empty body for each function, compiles that for Windows, and puts the debug
information in an ELF file. When two sources have the same name, the first one of this table decides:

| Source | What it has | License |
|---|---|---|
| The metadata of Microsoft (`.winmd`), from [windows-rs](https://github.com/microsoft/windows-rs) | the documented functions and types, with the library of each one | MIT |
| The headers of [MinGW-w64](https://www.mingw-w64.org) that zig has | the C library | ZPL 2.1 |
| [phnt](https://github.com/winsiderss/phnt) | `ntdll.dll` and `win32u.dll`, mostly without documentation | MIT |
| The headers for drivers of MinGW-w64 | the rest of the kernel | ZPL 2.1 |

[The texts of the licenses](../../src/engine/signatures/windows-LICENSE.txt) are next to the file. It has only declarations, and no code of these projects.

- `metadata.ts` reads the tables of a `.winmd` (ECMA-335), and `declarations.ts` takes the functions and types for x64 from them.
- `writeC.ts` writes them in C. The file of a function is its library, such as `kernel32.dll`, because C has no other place for it.
- `namedConstants.ts` has the constants that the metadata gives no type, such as the ones of `NTSTATUS`, and which parameters of `ntdll.dll` take some.
- `partsOfEnums.ts` divides an enum that has the options of several functions, so that each function has only its own.
- `renamed.ts` gives another name to one that C does not take twice, such as a value of two enums, and puts the real one back in the result.
- `toElf.ts` moves the debug information of the DLL into an ELF file.
- `headers/` says which headers to read, and has what MinGW-w64 lacks for phnt.

`numbers.ts` is another tool. It makes `src/loaders/pe/numberedNames.json`, with the names of the functions that programs import by their number, from
[pefile](https://github.com/erocarrera/pefile) (MIT).

The lines `nothing describes ...` are types of WinRT, which the metadata of Win32 only names.
