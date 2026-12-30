# `emulate` runs functions of programs for Windows, with our own functions of Windows

`gander emulate app.exe decrypt bytes:00ff` puts the program and its DLLs in the memory of the emulator, does the work of the loader of Windows, and runs the
function. The functions that it imports from the C library of Windows, and a few of the system, are ours: the files `windows*.c` of `src/emulator/libc` are a part of the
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
- The emulator has a table with the memory of the program: where each part is, and what the program can do with it. `mmap` and `mprotect` change it, and `VirtualQuery` reads it.
  At first `mprotect` said yes and changed nothing. The start of a DLL of MinGW asks for the pages with its constants, changes them, and locks them again, so the answers have to be real.
  The bytes between two blocks of `malloc` are of nobody, also when the program changes their page, so a write after a block still stops.
- A program can make code and change it. Icicle translates code once and never looks again, so the emulator forgets the translation of each place whose code changed, also when the program
  goes back to before that. Forgetting all of it was 190 times slower in a fuzzer, and lost which blocks ran.
- Memory that the program can both write and run is closed to writes at each snapshot, and the first write to a page opens it and says that its code changed. Without this, an input of the
  fuzzer could run the code that another input made in memory that was there before the function started.
- The functions that use files work with the files that the user gives ([ADR 0030](0030-files-in-the-emulator.md)): those of the system, such as `CreateFileW` and `MapViewOfFile`, and those of the
  C library, such as `_wopen` and `fopen`.
- `GetModuleHandle` finds the libraries that are here, the ones that a file here uses, and the ones of each process, such as `kernel32.dll`. `LoadLibrary` also finds the ones that each Windows has.
  `GetProcAddress` gives the function of a file that is here, or ours. For any other name it gives an
  address with nothing there, so the program stops only if it calls it, and the answer says the name: `it calls the import SetThreadDescription`. No function (0) would be a wrong answer about the system.
  The cost is that a program that asks for a function which no Windows has also gets an address. We know one such case, the names that start with `wine_`, and they give 0.
- Some of our functions know the answer only for some arguments, such as `LoadLibraryA` for a library that we do not know. Then the program stops at its call, as for a function that we do not have.
- The page of letters of the system is UTF-8. Most real ones have 1252 or another one, but UTF-8 is also possible, and then one conversion is enough.
- The environment is empty, there are no arguments, and the input and the output are a terminal, as for a program of Linux.
- The callbacks of the thread variables run first, as in Windows, and then the entry of each DLL, after the ones of the DLLs that it needs. The entry runs the constructors of C++ and
  `DllMain`. At first it did not run, because we thought that the start of the C library needs too much of the system. That is still so with a C library inside the DLL: 1 of 18 worked. With one outside
  (`/MD`, and the `msvcrt.dll` of MinGW), most of the start is in functions that we can do, such as `_initterm`, and they are 12. The entry then gave 1 in 32 of 37 DLLs of other people. It did in only
  2 of 53 DLLs of Windows itself: the others stop at a function of the system, most often `GetModuleHandleW`.
  Then we ran the entry of 778 libraries of PyPI and MSYS2, each one alone. 540 gave 1. 607 did with `rand_s`, 654 with the memory of the system, and 713 with its libraries and thread variables.
  Most of the others stop at a library that is not next to them, such as the one of C++. With the terminal and the letters, 9 of the 18 with a C library inside start too, and 14 of the 53 of Windows itself.
  `bun tools/corpus/main.ts starts` checks 94 of them.
- When the entry stops or gives 0, gander takes back all that it did, and `constructors` says why, such as `it calls the import RegOpenKeyExW`. Zeros in all the variables are easier to understand than half
  of a start. Windows ends the program there, but many functions work without the start. `--returns RegOpenKeyExW=2` also applies to the start, so the user can take it further.
- The entry of an .exe does not run. It goes to `main`, which does not come back to the function that the user wants. So the constructors of C++ of an .exe still do not run.
- `IsProcessorFeaturePresent` asks `cpuid`, so a program gets the same answer from both. The two that no bit of `cpuid` says are PAE, which the manual gives to each x64 processor, and `__fastfail`, where
  the emulator stops.
- `RtlAddFunctionTable` keeps nothing and says that it worked, although exceptions do not work. That is honest enough: only code that walks the stack uses the table, and it still stops at its own import, such as
  `RaiseException` for a `throw` or `RtlVirtualUnwind`. So no program goes on with a wrong result because of it, except after a `longjmp` (see below).
- `kernel32.dll`, `ntdll.dll`, `ucrtbase.dll` and the others of the system are never loaded, also when they are next to the program.
  `vcruntime140.dll` and `msvcp140.dll` are, because their functions work without a start. The one of `msvcp140.dll` stops at `_get_stream_buffer_pointers`, which asks for the inside of a `FILE`.
- An import of a PE file names its library, and only that one can give it. An import that the program looks for at its first call has its address from the start.
- `syscall` in the code of the program stops it. The numbers are not those of Linux, and each version of Windows has others.
- Exceptions do not work yet: a `throw` stops at `_CxxThrowException` or `RaiseException`.
- `setjmp` and `longjmp` work, because libraries of C such as libpng leave their errors with them. `setjmp` keeps the registers that the manual calls nonvolatile, the stack, MXCSR and the control word of
  the x87, in an order of our own: a program that looks inside its `jmp_buf` gets other values than in Windows. Ours also run when `vcruntime140.dll` is next to the program,
  because its `longjmp` walks the stack with functions of the system. A function that runs alone can call `longjmp` when only its caller has the `setjmp`. It stops at that call, for Linux too, so `fuzz` does not say that it is a bug. In Windows, `longjmp` also runs the destructors and the `__finally` blocks of the functions
  that it jumps over. Ours does not, and nothing says so: a program of C++ that jumps over an object keeps its memory and its locks. That needs to walk the stack, so it belongs with the exceptions.

## What comes next

In this order, by how many of the DLLs that we measured each one helps. Each step is alone, and none is decided.

1. The entry of an .exe until `main`, as `systemStart.ts` does for a static program of Linux. The C library inside an .exe asks for the same functions as the one of a DLL, which now work.
2. Exceptions of Windows: `RtlVirtualUnwind` and `_CxxThrowException`, with the unwind tables that the loader already reads. Then `longjmp` can run the destructors too.
3. The registry and `ntdll` tables, only for the DLLs of Windows itself. They are many functions, and each version uses others.
