# The types of Windows come from the metadata of Microsoft

An import of a program for Windows has the signature that its library declares, so a call shows all its arguments:

```
call     CreateFileW      (arg1, 0x80000000, 1, 0, 3, 0x80, 0)
```

In 63 real files, 1% of the calls to imports had arguments before, and 88.9% have them now.

## Rules

- **The types are a compiled program**, as the ones of libc are. A tool turns the declarations into C with empty bodies, clang compiles it, and gander reads the
  debug information. So there is one reader of types, and clang decides the sizes and offsets.
- **The metadata counts more than the headers.** Microsoft makes it from its own headers, and it says the library of each function. phnt has what Microsoft does not document, and
  MinGW-w64 has the C library. [How it is made](../../tools/windows-types/README.md).
- **The name decides, when the library is a part of Windows.** Windows moves functions between its libraries: `CreateFileW` of `kernel32.dll` is
  in `kernelbase.dll`, and a program can import it from `api-ms-win-core-file-l1-1-0.dll`. So gander does not ask for the same library.
  `CreateFileW` of `things.dll` gets nothing, and neither does `GetDeviceID`, which is another function in `tbs.dll` than in `dsound.dll`.
- **A function has the types of its other name**: `_o_rand` is `rand`, and `ZwClose` is `NtClose`.
- **Inside a library of Windows, its own functions have these signatures too**, by the names of its exports and of its PDB, which has no types for them.
- **Only x86-64.** ARM64 needs its own file, because some types have another size there.

## What we compared

- 5,149 of 5,204 structs have the size and the offsets of the headers of MinGW-w64. The others that we looked at are newer in the metadata, end in a field of any length, or are wrong in MinGW-w64.
- 7,436 of 7,442 functions have the same parameters, and none has another number of them.
- We looked at 1,602 functions inside 63 real files, at most 500 in each one. Of these, 47 are stubs of system calls, which always copy `rcx`. Of the others, only
  `RtlCaptureContext` reads a register that its signature does not have, because it saves all of them.

## Considered options

- **The type libraries of other tools**: IDA (TIL), Ghidra (GDT) and Binary Ninja have their own files of types. Each format needs another reader, and those files are a part of the other tool.
- **Only the headers of MinGW-w64**: they have fewer functions, and some sizes are wrong.
- **The headers of the SDK**: we did not find a permission to publish them, and the metadata has one.

## Consequences

- The file has 3.7 MB. gander reads its functions only when a command needs them, and keeps its tables in the cache.
- Constants are still numbers: `0x40` and not `PAGE_EXECUTE_READWRITE`.
- A function that a library exports only by its number, as many of `oleaut32.dll`, has no signature.
- Nothing describes the functions that no source has, such as those of `win32k.sys`.
