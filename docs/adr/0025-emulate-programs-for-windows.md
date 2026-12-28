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
- The functions of the callbacks of thread variables run first, as in Windows. The entry does not: the start of the C library needs too much of the system. So the constructors of C++ do not run.
- `kernel32.dll`, `ntdll.dll`, `ucrtbase.dll` and the others of the system are never loaded, also when they are next to the program.
  `vcruntime140.dll` and `msvcp140.dll` are, because their functions work without a start.
- An import of a PE file names its library, and only that one can give it. An import that the program looks for at its first call has its address from the start.
- `syscall` in the code of the program stops it. The numbers are not those of Linux, and each version of Windows has others.
- Exceptions do not work yet: a `throw` stops at `_CxxThrowException` or `RaiseException`.
