# The types of Windows come from the metadata of Microsoft

An import of a program for Windows has the signature that its library declares, so a call shows all its arguments:

```
call     CreateFileW      (arg1, GENERIC_READ, FILE_SHARE_READ, 0, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, 0)
jne      0x1800014e1      if GetLastError() != ERROR_ACCESS_DENIED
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
- **A number has the name of its constant when the type is an enum.** This is true for any program, also with its own enums. The newest metadata says only `DWORD`, and an older
  one says `PAGE_PROTECTION_FLAGS`, so the enum of the older one goes in the place of a number of the same size. `NTSTATUS`, `HRESULT`, `HKEY` and `POOL_FLAGS` are enums here
  too, and `namedConstants.ts` has the few parameters that no metadata describes.
- **A number can be several options**, as `MEM_COMMIT | MEM_RESERVE`. Values that share bits are one choice, as in Ghidra, so 6 is not `4 | 2` in a list from 1 to 5.
  Numbers in a row, as 1, 2, 3 and 4, are one choice too, so 5 is not `4 | 1`. When one part has no name, gander shows the number. A name for more than two options goes first, as in
  `KEY_READ | KEY_WOW64_64KEY`.
- **Each function has only the names that it takes.** The metadata puts the options of several functions in one enum, so `0x1f0003` was `EVENT_ALL_ACCESS` for `OpenSemaphoreW` too.
  `partsOfEnums.ts` divides those enums by function. `SetConsoleMode` gets a keyboard or a screen, and nothing says which one, so 7 stays a number.
  One case is left: `0x20000` is `WS_GROUP` for a button and `WS_MINIMIZEBOX` for a window, and gander says `WS_GROUP` when the style is not all of `WS_OVERLAPPEDWINDOW`.
- **No name is better than a wrong one.** Each interface gives its own meaning to an `HRESULT` such as `0x80040201`, so only the codes of COM have a name there. From
  `0x10000` to `0x100000`, the last options of `CreateFile` have several names for one number, so they have none.
- **A function that a program imports by its number has its name** for `oleaut32.dll`, `ws2_32.dll` and `wsock32.dll`: `#6` is `SysFreeString`. Only the numbers that two versions of Windows
  have with the same name count. The library still finds the function by its number.
- **Only x86-64.** ARM64 needs its own file, because some types have another size there.

## What we compared

- 5,149 of 5,204 structs have the size and the offsets of the headers of MinGW-w64. The others that we looked at are newer in the metadata, end in a field of any length, or are wrong in MinGW-w64.
- 7,436 of 7,442 functions have the same parameters, and none has another number of them.
- We looked at 1,602 functions inside 63 real files, at most 500 in each one. Of these, 47 are stubs of system calls, which always copy `rcx`. Of the others, only
  `RtlCaptureContext` reads a register that its signature does not have, because it saves all of them.

- Of 24,790 constants that the headers of MinGW-w64 have too, 24,728 have the same value. We looked at the others: they are limits that grow with each version of Windows, or have two
  values in the headers. Two groups were wrong in the metadata, and `namedConstants.ts` corrects them. The documentation of Microsoft gives the value of 2,666 names, and all are the same.
- We compiled 32 programs with about 67,000 random calls and conditions, at five levels of optimization. gander gave no name with another value.

- In 63 real files, the calls give 2,428 numbers to parameters with an enum, and 2,238 (92%) have a name. In conditions, 750 numbers have one.

## Considered options

- **The type libraries of other tools**: IDA (TIL), Ghidra (GDT) and Binary Ninja have their own files of types. Each format needs another reader, and those files are a part of the other tool.
- **Only the headers of MinGW-w64**: they have fewer functions, and some sizes are wrong.
- **The headers of the SDK**: we did not find a permission to publish them, and the metadata has one.

## Consequences

- The file has 3.7 MB. gander reads its functions only when a command needs them, and keeps its tables in the cache.
- A number whose parameter is only `DWORD` in all the sources is still a number, such as the time of `WaitForSingleObject`.
- Microsoft uses other numbers only between its own libraries, as `#2521` of `user32.dll`, and nothing public says their names.
- Nothing describes the functions that no source has, such as those of `win32k.sys`.
