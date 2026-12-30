# `emulate` runs functions of programs for Windows, with our own functions of Windows

`gander emulate app.exe decrypt bytes:00ff` puts the program and its DLLs in the memory of the emulator, does the work of the loader of Windows, and runs the
function. The functions that it imports from the C library of Windows, and a few of the system, are ours: `src/emulator/libc/windows.c` is a part of the
libc of gander ([ADR 0024](0024-emulate-with-libraries.md)). Its functions take their arguments as Windows gives them (the attribute `ms_abi` of the compiler) and then
call musl, or the functions that the emulator does itself, so a bad write stops at its exact byte. At any other function of the system, the program stops, and the answer says its name.

## Considered options

- **Teach the emulator the registers of Windows**, so that it does `malloc` and `memcpy` for both systems. Only 35 functions would work, and the others need code anyway.
- **Load the real DLLs of Windows**, as Qiling does. The user needs a copy of Windows, `ntdll` needs a system that starts it, and the results change with each version.
- **Do a large part of the system**, as Speakeasy does with files, the registry and the network. That is for malware that has to run whole. gander runs one function, and a wrong answer
  about the system is worse than none.
- **Use the code of Wine.** Its license (LGPL) is not the one of gander, and its functions need its server.

## Consequences

- The functions are made from the manuals of Microsoft. They differ from musl where a program can see it: `long` has 4 bytes, `rand` gives the numbers of Windows, a letter
  of `wcslen` has 2 bytes, and `strcpy_s` gives an error.
- The program has a TEB and a PEB with what the code reads without a call: the limits of the stack, the thread variables, the numbers of the process, and where the image is. The rest is zeros,
  so code that looks for functions in the list of modules stops there.
- The callbacks of the thread variables run first, as in Windows, and then the entry of each DLL, after the ones of the DLLs that it needs. The entry runs the constructors of C++ and
  `DllMain`. At first it did not run, because we thought that the start of the C library needs too much of the system. That is still so with a C library inside the DLL: 1 of 18 worked. With one outside
  (`/MD`, and the `msvcrt.dll` of MinGW), most of the start is in functions that we can do, such as `_initterm`, and they are 12. The entry then gave 1 in 32 of 37 DLLs of other people. It did in only
  2 of 53 DLLs of Windows itself: the others stop at a function of the system, most often `GetModuleHandleW`.
  Then we ran the entry of 778 libraries of PyPI and MSYS2. 540 gave 1, and 70 stopped at `rand_s`, so we added it: now 607 do. 106 stop at `VirtualQuery`.
  `bun tools/corpus/main.ts starts` checks 94 of them.
- When the entry stops or gives 0, gander takes back all that it did, and `constructors` says why, such as `it calls the import GetModuleHandleW`. Zeros in all the variables are easier to understand than half
  of a start. Windows ends the program there, but many functions work without the start. `--returns GetModuleHandleW=0` also applies to the start, so the user can take it further.
- The entry of an .exe does not run. It goes to `main`, which does not come back to the function that the user wants. So the constructors of C++ of an .exe still do not run.
- `IsProcessorFeaturePresent` asks `cpuid`, so a program gets the same answer from both. The two that no bit of `cpuid` says are PAE, which the manual gives to each x64 processor, and `__fastfail`, where
  the emulator stops.
- `RtlAddFunctionTable` keeps nothing and says that it worked, although exceptions do not work. That is honest enough: only code that walks the stack uses the table, and it still stops at its own import, such as
  `RaiseException` for a `throw` or `RtlVirtualUnwind`. So no program goes on with a wrong result because of it.
- `kernel32.dll`, `ntdll.dll`, `ucrtbase.dll` and the others of the system are never loaded, also when they are next to the program.
  `vcruntime140.dll` and `msvcp140.dll` are, because their functions work without a start. The one of `msvcp140.dll` stops at `GetModuleHandleW`.
- An import of a PE file names its library, and only that one can give it. An import that the program looks for at its first call has its address from the start.
- `syscall` in the code of the program stops it. The numbers are not those of Linux, and each version of Windows has others.
- Exceptions do not work yet: a `throw` stops at `_CxxThrowException` or `RaiseException`.
