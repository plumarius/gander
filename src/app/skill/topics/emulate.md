# Check an idea by running one function

`emulate` runs one function in an emulator. It never touches the system, so it needs no permission.

```sh
gander emulate ./a.out session --returns getppid=5     # what a function or a system call gives back, without running it
gander emulate ./a.out read_name --stdin input.txt     # what it reads from stdin
gander emulate ./a.out load_image text:photo.png --file photo.png=./photo.png     # a file that it opens
gander emulate ./a.out convert text:in.png text:out.png --file in.png=in.png --get out.png=./out.png     # and one that it writes
gander emulate ./a.out parse_option '{u32:2 text:size {u8:1 zeros:64}}'     # a struct with addresses
gander emulate ./a.out next_token --set position=3 --set 0x4020=text:hello    # global variables
```

A function can be in a library that comes with the program. Name the program, not the library, because a library can use what the program has:

```sh
gander emulate ./a.out parse_header text:hello --libraries ./lib      # one that the program takes from a library, or that only a library has
gander emulate ./a.out libfoo.so.1:parse_header text:hello            # when more than one file has the name
```

The libraries in the folder of the program need no `--libraries`. All of them are in the memory, linked as on a real system, except libc, which is
the one of gander. `file` says that the function is in a library, and then the names in the arguments, in `--set` and in the answer are of that
library. Something of another file has its name before it, as in `libbar.so:count = 0x4` or `a.out:config`. `fuzz` takes the same functions.

A function of a program for Windows (PE) runs too, with its arguments where Windows puts them, and its DLLs next to it or in `--libraries`: `store.dll:open_it`.
The functions of the C library of Windows run, with those of the system for files, memory, libraries, threads, texts and time, such as `CreateFileW` and `GetProcAddress`. At another one, such as `CreateProcessW`,
the function stops: give its result with `--returns CreateProcessW=0`. The start of a DLL runs before the function, with its constructors of C++ and its
`DllMain`. When it fails, all that it did is taken back, and `constructors` says why, such as `sub_180001140 (the start of the DLL) did not finish: it calls the import RegOpenKeyExW`.
Then a global variable that it fills has its first value, most often zeros: give the result of that function with `--returns RegOpenKeyExW=2`, which also applies to the start, or the value of the variable with `--set`.
A function that the program finds with `GetProcAddress` stops it only when it calls it, with its name, and `--returns` works for it too.
The entry of an .exe does not run, so the variables that its constructors fill always need `--set`. A `throw` stops at the import `_CxxThrowException` or `RaiseException`.
`longjmp` works, but Windows also runs the destructors and the `__finally` blocks of the functions that it jumps over, and `emulate` does not.
`wide:hi` is a text of UTF-16, which the functions with a `W` at the end of their name take: `gander emulate a.dll load 'wide:C:\photo.png' --file photo.png=./photo.png`.

A function that opens a file finds only those of `--file <name>=<path>`. The name is the one that the function opens, and `photo.png`, `./photo.png` and `/photo.png` are the same.
What the function writes stays in the emulator: `files` in the answer says `out.png (120 bytes)`, and `--get <name>=<path>` copies it here. A file that it makes from zero,
as `fopen(name, "w")`, needs nothing. In a program for Windows, `C:\Photo.png` and `photo.png` are the same too, and
`--file photo.png=./photo.png` and `--returns open=-2` also work for `CreateFileW`, `_wopen` and `fopen`. Folders, sockets and memory that two programs share stop the function.

An argument is a number, `text:...`, `wide:...` (UTF-16), `bytes:<hex>`, `zeros:<size>`, `file:<path>` (`textfile:` puts a zero after it) or a name in the file. A number is never an address: `.data+0x40` is one. Put `--`
before negative numbers, and the options before the `--`.
A struct is `'{...}'` with its members, each one where C puts it: `u8:`, `u16:`, `u32:` and `u64:` with a number, `skip:12` for 12 bytes of zeros,
and any argument, which has 8 bytes. `text:`, `zeros:`, a name and another `{...}` give an address there, and `*(argument 1+0x8)` is the memory at the address in the member at 8. The function can use exactly the bytes of an argument or of what `malloc` gave: one byte before or after them
stops it at that instruction, and so does memory after `free`. gander does not see one member of a struct written over another: compare
the offsets that changed with the members. The answer has only the parts of an argument that changed, such as
`argument 1+0x48`. In a static program, `strlen` and others choose the best code for the processor: `emulate` runs the chosen one.
The functions of libc that it imports run too, with the code of musl, changed to give a program of glibc the results of glibc. When a function can still give another result, `note` says which one and why: check that step with `run`. A static program runs from its
start to `main` first, because its libc prepares there what its functions use. `output` has what the program prints.
gander also does the `malloc`, `calloc`, `realloc` and `free` of the file itself, except when you emulate one of them. The constructors
of the file and of its libraries run before the function, which can take some seconds in a large program of C++, and `constructors` says which ones could not finish. The clock starts in 2026, and each instruction takes a nanosecond. The time zone is UTC, `getrandom` gives the same bytes in each run, and there is only one thread: the function stops when it makes another one.
The answer says why the function stopped:

- `it returned`, with the result and what it changed.
- `it throws std::runtime_error "bad header", and does not catch it`: an exception of C++ goes out of the function, and `where` is the `throw`. One that the
  function catches does not stop it. It is not a bug by itself: look at who catches it in the callers. `fuzz` does not list these.
- `it reads 0x0, and it cannot`: a bad access, and `where` says where.
- `it writes argument 1+0x40, and argument 1 has 64 bytes`: it goes over the end.
- `it reads 0x7f8000000025 (malloc), right after the 5 bytes that malloc gave`: the same for memory of `malloc`.
- `free gets 0x7f8000000020 (malloc), which is free already`: the program frees it twice.
- `memset uses more memory than the emulator gives`: more than 200 MB. Often a size is wrong.
- `it uses the import _rtld_global_ro`: data of another library, which is not here. `note` says which one can have it.
- `it calls the import EVP_sha256`: a function of a library that is not here. Give its folder with `--libraries`, or a result with `--returns`.
  The function then only gets the number: an import that also writes memory did not write it.
- `it calls the import dlopen`: `note` says the library that it opens, and gander only has the ones that the program needs from its start. `--returns dlopen=0` says that it is not there. `dlsym` works, also for the
  functions of libc. When it finds nothing it gives 0, and `note` says the name: if the real system has that function, give its result with `--returns <name>=<result>`.
- `it calls the import abort`, `exit` or `__chk_fail`: the program ends itself. `__chk_fail` is a write over the end that the compiler checks.
- `fopen calls open("notes.txt", 0x8000) of the system`: `fopen` is what the function called, and nobody said if there is such a file. Give it with `--file notes.txt=./notes.txt`,
  or say with `--returns open=-2` that no file is there, except those of `--file`. `stat`, `access`, `unlink`, `rename` and `readlink` take a result in the same way.
- `getppid calls getppid() of the system`: gander does not know the answer. Give the result with `--returns getppid=5`.
- `fread writes 0x7f8000000030 (malloc), right after the 16 bytes that malloc gave`: it reads more from the file than its memory can have.
- `it calls the function 0x18 of the system`: a program for Windows that asks the system without a DLL.
- `it stops itself`: an instruction such as `ud2`, `int3` or `int 0x29`, which compilers put where the code must never get.
- `it was stopped while it ran`: the time of `--seconds` ended.
- `the emulator does not know this instruction`: most of AVX-512.

A bad access with arguments that no caller gives is not a bug in the program. Look at the callers
before you call it one.
