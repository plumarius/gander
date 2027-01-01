# `emulate` loads the libraries of the program, but not its libc

`gander emulate ./a.out parse_header` puts the program and the libraries that are here in the memory of the emulator, and does the work of the loader:
the first file that has a name gives it to all, in the order of the system. The user names the program, also for a function of a library, because
a library can use variables and functions of its program. The names that only one library has need nothing else, and
`libfoo.so.1:parse_header` says which one.

The libc of the system stays out. Its functions need what the start of the program prepares, and gander already has its own (musl), which knows where each block of `malloc` ends.

## Considered options

- **Only the file of the function**, with `--returns` for the rest, as gander did before. A function that calls another library then almost never ends, and most programs of C++ need libstdc++.
- **Run the whole program and jump to the function**, as some people do with Qiling. The system is needed, and the state is that of one moment of one run.
- **Load all, also libc**, as CLE does for angr when the user asks for it. angr replaces most functions of libc with its own for the same reason.
- **Load a library when the code first calls it.** Data has no call, and the constructors of a library have to run before the program uses it.

## Consequences

- Each file has its own place for thread variables, the program first, as the system does it. `__tls_get_addr` gets where that place starts instead of the number of the file.
- The constructors run too, those of a library after the ones of the libraries that it needs. A large program has hundreds, and they take some seconds.
- A library built for glibc can need something that musl does not have. The function stops there and says its name.
- The code of C++ that looks for the `catch` of an exception asks libc which files are in the memory. gander writes that list for its libc.
- `dlopen` does not work, because our libc has nothing that loads libraries.
- A fuzzer still only counts the blocks of the file that has the function.
- A program of glibc sees more than names: the layout of `regex_t` and `locale_t`, the numbers of `rand`, the text that `strerror_r` gives. Our libc is built two times: `libc.so` is musl alone, and `libc-glibc.so`, for the programs that are not of musl, has our own version of those functions. The functions of musl inside of it use them too. `tools/same-libc` compares it with a real glibc, function by function, and `known.json` there has what is still different. `emulate` says in `note` when a program meets one that it could not see alone, such as an hour that exists twice for `mktime`.
- There is one processor and one thread, and the number of the process is the one of the thread. So `getpid`, `sched_getaffinity` and `pthread_getattr_np` have an answer, and `pthread_create` has none:
  a program that gets an error there would go on in a way that no real one does. The user can give a result with `--returns`.
- `mmap` at a fixed address works only without a file, and over memory that the program already has and that did not come from a file, as a JIT does to keep addresses for its code. Anywhere else, gander stops. It also stops at `madvise` with `MADV_DONTNEED` over memory of a file, because Linux would read the file again.
- A static program has its own libc, so gander runs it from its first instruction to `main`, with a stack as the one that Linux gives. When that fails, only its constructors run.
