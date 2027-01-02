# What gander does

- It is a daily tool for one security researcher first. It has no collaboration and
  no plugins from other people in the first version.
- It reads, debugs and emulates. It does not change binaries, and it does not
  decompile.
- It targets code from normal compilers
  ([ADR 0004](../adr/0004-assume-normal-compilers.md)).
- It opens a project with one or many binaries. A click on a call to an import goes to
  the right library ([ADR 0008](../adr/0008-projects-with-many-images.md)).
- After the first version, analyzing crashes and auditing by hand come first
  ([workflows](research-workflows.md)).
- An LLM agent can do what the user can do, through the command line
  ([ADR 0009](../adr/0009-agents-are-first-class.md)).
- It runs in the terminal. The mouse is as important as the keyboard: whatever looks
  like a thing can be clicked. A left click follows it, a right click shows its
  actions, and hovering shows a summary.

## The omnibox

| Input | Finds |
|---|---|
| `main` | functions, symbols, addresses |
| `>rename` | actions |
| `"usage` | strings |
| `:todo` | comments |

## Code outside of a function

`gander code ./a.out 0x601310 40` shows 40 instructions from any address. The other commands need a function, and code in the data has none.
It reads one instruction after the other and does not make a function, so the analysis stays the same. When the address is in the
middle of an instruction, the first ones are wrong. `disassemble` of gdb also needs a function there, and `x/20i` does not.

## Two versions of a file

`gander changes ./old ./new` gives the functions, the data and the strings that are not the same, and with a function, a diff of its code. BinDiff and
Diaphora answer the same question. A security update of a library then has few rows: the one of libtiff for its PixarLog decoder has 6 functions and 2 strings.

The functions are paired as `project update` does it: by name, by equal code, and by what equal code uses. Here gander also pairs those that are by far the most
similar to each other, and says that it is only probable. `project update` does not, because a name of the user in a wrong place is worse than none.
What the linker moves is not a change. A call that goes to another function is one, also when the bytes around it are equal.
When three functions or more only have the same text in the place of another one, they are one row: SQLite writes its version in the errors of 83 functions, and
these rows hid the fix. A number that goes to the same call can change too, because it is often the line of the source, and the row says it. With `--json`, the row has all the functions.
In a diff, a place of the stack that moved in the whole function is not a change either, and the answer lists these places.

## The screen

Functions are on the left and the listing is in the centre. What uses the function is at the
right. Registers and the stack appear there while a target runs. The first version has no graph view,
but the listing marks the basic blocks. Arrows for the jumps can come later.

The first version of the screen has the functions, the listing of one function, the value and the bytes of
data, names and comments, and the omnibox with functions, data, addresses, comments and actions. Still missing:
strings in the omnibox, the right click menu, the summary on hover, and the arrows for jumps.

Registers have the plain color, because they are the most common part of a listing and color
on them hides the rest. A click on one highlights it in all the instructions, under any of its
names. A jump or a call shows the name of its target in the place of the address. A line at the
left joins the instructions of a basic block, and has another color for the selected block.
These ideas come from loupe.

Symbols of C++ and Rust have the name of the source everywhere, as in `Shape::area` for `_ZNK5Shape4areaEv`. It has no
parameters, as the names in the debug information. Commands and the omnibox also take the name of the symbol. A part or a
copy that the compiler made keeps its ending, as in `Shape::area.cold`, because it is not the whole function. A part is at the end
of the listing of its function, below its name, and not in the list of functions. The types of
parameters are in the name of a symbol, so the search looks there only when the text starts with `_Z` or `_R`.

`strings` finds text in the data, and says which code and which pointers use it. It has a string of C for each place that
something uses, because the linker puts `open` inside of `reopen`. Rust and Go write one string after another without a zero,
so gander ends each one where something uses the next.

A compiler makes a short text into numbers: `strcmp(s, "GET") == 0` is three comparisons of one byte, and a longer text has eight letters in
each `movabs`. gander joins them when they are about bytes next to each other in the same thing, and the code goes on only when each one is
equal. `strings` has them with the address of the first instruction, and the listing says `compares "GET"` there. It does the same for a text
that the code writes. The parts of a text in vector registers are in the data, so they are strings already.

`main` has its name also without symbols: it is the function that the start of the program gives to `__libc_start_main`. A static program
does not have that name, so gander knows the call by its other arguments. They come from what the system gives to each program: rdx,
or the number of arguments at rsp. This works for glibc, uClibc and musl. A program that starts in another way, as with diet libc, has no name for `main`.

A program of C++ without symbols still has the names of its classes. gander reads them with their bases and their tables, and
names each virtual function by its class and place, as in `HttpServerState::virtual_6`. `gander classes` lists them.

In a program built with MSVC the same comes from two sources. Most files of Windows have no RTTI, and there the names of the tables in the PDB, such as
``Square::`vftable'{for `Named'}``, say the classes, but not all of their bases, so gander says that it does not know them. With RTTI, the bases are known
also without a PDB, and the tables get the names that a PDB would have. A function that is only in a table for another part of the object has no
name such as `Square::virtual_0`, because it does not get the start of the object.

A click on a string, a symbol or an address in data shows its bytes in the centre, in
hexadecimal and as text, and `escape` goes back to the code. The view shows all the memory
around them, so padding and unknown bytes are visible. Names and pointers are at the right of
their row: the pointers are the ones that the system writes, and in a file that never moves
also the values that are the address of a function or a name. `h` changes between code and its bytes.

A variable with a type in the debug information shows its value and not its bytes. Each part
has a row, as an initializer in C: `[13] = { .function = s_get_limits, .size = 0x28 }`. Parts
with only zeros are left out of the row, which C fills with zeros too, and `enter` opens the
row to show all of them. When a row is too long, `/* +2 */` says how many parts are missing. A
string of Go, Rust or Zig, which is a pointer and a length, shows its text. `h` goes to the bytes.

A panel at the right shows what uses the thing in the centre: calls, jumps, reads, writes, code
that computes its address, and pointers in the data. A wide screen has it from the start, and
`x` shows or hides it in any other. Jumps inside a function are not uses of it. The uses of an
import are those of its stubs and of the places where the system writes its address, so
`gander uses <file> recv` finds all the direct calls to `recv`.

In a file that never moves, code can have an address as a plain number, as in `mov edi, 0x402010` or `mov qword ptr [rdi + 8], 0x401310`,
or with an index, as in `[rax*8 + 0x5100]`.
gander takes it as an address when the program has data there, so a few big constants can look like one.

A function that comes from libc shows its signature, also in a program without debug information, and
`gander type <file> sockaddr_in` shows the types of libc. The program must take the function from libc: one with
the same name in another library has other types. [How they are made](../../tools/libc-types/README.md).
A program for Windows has the same for the functions of Windows and its C library, so `gander type app.exe OVERLAPPED` works
([ADR 0027](../adr/0027-types-of-windows.md)).

A static program has the code of its libraries inside. Without symbols, gander compares its functions with the ones of the libraries that it knows, and
gives them their names, and the signature when they are of libc. What a known function uses gets its name too, such as `stdout`. `gander inside` lists the libraries, `gander functions --own` the
functions of none, and `gander learn libfoo.a` teaches one more. The names of the file and of the user always come first
([ADR 0019](../adr/0019-know-libraries-by-their-code.md)).

The listing says what an instruction means when the types say it. gander follows each value of a function through
the registers and the stack, from what is known: the variables of the debug information, and the parameters and
results of the functions that it calls. So a program without debug information shows the structs of libc:

```
mov      edi, dword ptr [r14 + 4]          domain = addrinfo->ai_family
mov      esi, dword ptr [r14 + 8]          type = addrinfo->ai_socktype
call     socket                            (addrinfo->ai_family, addrinfo->ai_socktype, addrinfo->ai_protocol)
test     eax, eax
js       0x1860                            if socket() < 0
```

A conditional jump says what must be true for it to happen, and a call says what it gives to the function. A value has the shortest text that
gander knows: the name of its variable, how the code made it, or the register that has it at that row.

- `socket()` is what that call gave back. With several calls to the same function, `fread()@1854` has the end of the address of the call.
- `arg1` is the first argument of the function on screen, when it has no name.
- `u8[rbx + 1]` is the byte that the code read there. `i8` is a byte with a sign. The program can have written another one since.
- The names of the registers say how many bytes a computation has. `eax*32` loses what does not fit in 4 bytes. `u32(...)` is around such a computation inside of one with 8.
- `signed` and `unsigned` say how the jump compares, when it can change the answer.
- `?` is an argument that gander does not find, such as a number with a fraction, or one that is not the same on all the paths to the call. `...` means that the function can take more.

When nothing says what a function takes, gander looks for the registers that its code reads before it writes them. In three programs of C and C++ with
debug information, 1,464 of 1,516 functions (96%) have the right number. The others can have fewer: an argument that the function never uses looks as if it was not there.
Go functions without a signature show no arguments. A row says nothing when the comparison is before a call, or when several paths come together after it.

`domain` is the parameter of the next call that the instruction prepares. A `catch`, and the code that destroys the local variables after an exception, know what the registers had at the call that threw. When the compiler uses the same place of
the stack for two variables, the debug information says in which block of the source each one is. When gander still cannot tell which one it is, it says nothing. A function with more than
100 KB of code does not have this. In programs with debug information, more than 99% of what gander deduces without
the variables is the same as what they say.

A place of the stack has the name of its variable, or one such as `var_48`: 0x48 bytes under the return address. `gander frame`
shows all of them. Here nothing says how large the buffer `var_48` is, but what writes more than 40 bytes in it changes the
registers that the function keeps, and after 72 bytes the return address:

```
$ gander frame app locals
offset  name            type  size  room  uses
-0x58   var_58          -     8     16    2
-0x48   var_48          -     -     40    1
-0x20   saved_rbx       -     8     8     0
-0x18   saved_r14       -     8     8     0
-0x10   saved_r15       -     8     8     0
-0x8    saved_rbp       -     8     8     0
0x0     return_address  -     8     -     0
```

`size` is the one of the type, or the most bytes that one instruction uses. `room` is how many bytes there are until the next place. On the screen,
`ctrl+k` shows it at the right, with the bytes that the function has on the stack at the selected row, and Enter goes to the next use of a place.

`gander rename <file> <address> <name>` and `gander comment <file> <address> <text>` keep what the user
finds, and `undo` and `redo` go back and forth. The name of the file still finds a function with
a new name.

On the screen, `n` names what the selected row refers to, such as the function that it calls. In any other
row it names the function or the variable on screen. `;` writes a comment at the row, and `ctrl+z` undoes
the last edit of the user. An open screen shows in half a second what a command or an agent writes.

`gander declare <file> <text>` says in C what a type has inside, or what a function takes and returns. gander takes the type to
the functions around it, so one declaration can explain many functions:

```
$ gander declare app "struct conn { int fd; char *buf; };"
$ gander declare app 0x10016f0 "int parse(struct conn *c)"
```

After that, the callers of `parse`, and the functions that they give the same pointer to, show `conn->fd` in the place of `[rbx]`.
What came from another function has a dimmer color, and the title says from which one. When two functions disagree, gander shows no
type, and says who says what. `declare --remove` and `undo` take it back. On the screen, `y` declares the function in the centre. This
needs a compiler of C: `zig cc`, or another clang in `GANDER_CC`.

In C++ the names help too. After `struct Shape` alone, `Shape::grow(Text *)` shows `rdi: Shape *, from its name`, and so do the other
methods that gander can prove are not static.

The struct can also start empty. After `int parse(struct conn *c)` alone, the listing shows `c+0x10` for what `conn` does not say yet. `n` on that row asks
for the member, and proposes one with the size that the code uses, `long field_10`. On a member that has a name, `n` changes the name.
The command is `gander field app conn 0x10 "long used"`.

`gander include app zlib.h -I ~/zlib` does it for a whole library: the imports and the symbols of the program with the name of
a function of the header get its types. `-D NAME=value` is for a header that needs a macro, and `gander types` says which header
each type came from. On the screen, it is an action of the omnibox.

`gander mark <file> <function> suspicious "the length is not checked"` says what is known about a function that somebody
read, and `reviewed` says that it is fine. `gander marks <file> unmarked` gives what is left to read. On the screen, `v`
marks as reviewed, `!` marks as suspicious and asks why, and `/` leaves only some of the functions in the list. The marks of an
agent have another color.

`gander crash <file> <log>` finds the code of each call in a crash log of ASan, Valgrind, gdb, systemd, glibc or the
kernel of Linux, also when the file has no symbols. It finds where the file was in memory from the calls that say it, or from
the names and the last three digits of the addresses. `gander crash a.out core` does the same with a core dump of
Linux: one stack for each thread, with the unwind rules of each file, as gdb does. It needs the libraries of the computer that crashed, and it
says which one is missing. It does not guess calls. A dump of Linux before 3.7 does not say which files the process had, so gander
reads them from the list that the dynamic linker has in memory, as gdb does.

On the screen, `gander a.out --crash asan.txt` or the key `l` shows the stacks of the log at the right and goes to the instruction that
failed. `]` goes to the caller and `[` goes back to what it called.

A core dump is like a process that a debugger stopped, as in gdb, IDA and Binary Ninja, but it cannot run again. The same panel has
the calls, their variables, the other threads, the registers and the stack, and `alt+m` shows the memory. Linux leaves out of the dump what is the
same in a file, such as the code, so gander reads that from the program and the libraries, as gdb does. The bytes that nobody has are empty,
also in the pages that protect the stack of a thread, where gdb shows zeros. The screen goes to the first call in the
program and not to the one in libc, where gdb starts, because after `abort` that one says nothing. gander does not open a core dump of another build of the program, and gdb only warns.

A core dump is also a file for the commands about data, as in Ghidra and `objdump`: `gander strings core`, `bytes`, `uses` and `mappings` read the memory of the process
without the program. What Linux left out is missing there, and it is not zeros. `gander heap core` goes through the blocks of glibc and says where the first broken one is, as pwndbg does.

`gander routes <file> <function>` shows how data from outside can get to a function. For each input of the program, such as
`recv` or `fread`, it finds the closest function that reaches both:

```
source  meeting  toSource              toFunction
fread   main     main+0x52 > fread     main+0x8c > parse+0xac > put_item
```

It follows calls and addresses of functions that code takes, and not the data, so a route does not prove that the data arrives.
It also follows a call that takes the function from a table or a variable, when the values of the function that calls say it:

```
source  meeting  toSource            toFunction
recv    handle   handle+0x1c > recv  handle+0x40 (in the table 0x5100) > do_add
```

`at first` says that the program can change the table. A pointer that goes to another function as an argument or through the heap is in no route, and
`(pointer)` says where the callers end because no known call uses the data that has the function. When no code from outside gets there, `(no caller)` gives
the functions that nothing calls, such as a part of a library that the program does not use. On the screen, `i` shows the routes at the right.

`gander function <file> <function>` gives in one answer what is needed to understand a function: its signature,
what uses it, what it calls, its strings, its data and its code. The text cuts a long list, and `--json` has
all of it. For a call through a register or through a table it follows the values of the function, and says `strcmp`, or `one of 3 in 0x5100: do_add, do_list, do_quit`.
When the function comes from data that the program can write, it says `at first`. With `--limit` and `--skip`, any command gives its rows in parts and says how many are left.
`gander skill` prints the guide for LLM agents, and `gander skill setup` installs a skill that leads to it. The guide has what most work needs, and
`gander skill run` prints one more page about `run`. An agent pays for all that it reads: when the guide was one text of 25,000 letters, it was
a fifth of everything that the agents of [the benchmark](benchmark.md) read.

`gander emulate <file> <function> [arguments]` runs one function in an emulator. The function never touches the
system: a system call stops it. The answer has the result, and the arguments and variables that changed:

```
$ gander emulate network.so add 7 text:bob
stopped       it returned
result        0x7f8000000020 (malloc)
instructions  29
clients       0x7f8000000020 (malloc)
```

The answer has only the words of an argument that changed, such as `argument 1+0x48`. The function can use exactly the
bytes of an argument or of memory of malloc. One byte more stops it: `it reads argument 1+0x3, and argument 1 has 3 bytes`.
The program and its libraries, those next to it or in `--libraries ./lib`, are in the memory together, except the libc of the system.
`libfoo.so.1:name` is a function that only a library has. The constructors of the files run before the function, and the answer says which ones could not finish.
`--set count=3` or `--set 0x4020=bytes:00ff` gives a global variable a value before the function runs.

The function never sees the disk. It finds the files that the user gives, by the names that it opens, and what it writes stays in the emulator ([ADR 0030](../adr/0030-files-in-the-emulator.md)):

```
$ gander emulate files add_line text:notes.txt --file notes.txt=notes.txt --get notes.txt=longer.txt
stopped       it returned
instructions  806
files         notes.txt (56 bytes)
note          longer.txt has the 56 bytes of notes.txt
```

At a file that nobody gave, it stops: `fopen calls open("notes.txt", 0x8000) of the system`. `--returns open=-2` says that no other file is there.

An argument is a number, `text:bob`, `wide:bob` (UTF-16, for Windows), `bytes:00ff`, `zeros:64`, `file:in.bin` or a name in the file. A negative number goes after `--`.
gander does what the functions of libc do, such as `malloc` and `strcpy`. An import that no file has stops the
function, unless `--returns getppid=5` says what it gives back. An import that is optional does not exist. A name that the program looks for with `dlsym` is
found in its files and in the libc of gander, and `dlopen` only opens the libraries that are in the memory already. A function of Go
since 1.17 also runs, with a goroutine that is all zeros, and gives all its results: `half: 3, odd: true`. Still missing: structs that
are not behind a pointer (also the strings and slices of Go), arguments of Go on the stack, closures of Go that use variables from outside, and most AVX-512 instructions.

A function of a program for Windows runs in the same way ([ADR 0025](../adr/0025-emulate-programs-for-windows.md)). The functions of the C library of
Windows and some of the system run too, such as `CreateFileW`, `GetProcAddress`, `memcpy_s`, `fopen` and `printf`. The function stops at any other: `it calls the import RegOpenKeyExW`.
It finds the files of `--file` by the rule of Windows, where `C:\Photo.png` and `photo.png` are the same.
The start of each DLL runs before the function, with its constructors of C++ and its `DllMain`. When it needs something that is not here, or gives 0, the DLL is as if it never started, and the answer says why.
Still missing: exceptions, the registry, texts of UTF-16 as arguments, and what an .exe runs before `main`, such as its constructors of C++.

`gander fuzz <file> <function> <arguments>` runs a function with many inputs, to find the ones that break it. `input` is where the
bytes go that change, and `size` is how many there are:

```
$ gander fuzz cjson.so cJSON_ParseWithLength input size --seed a.json
places        sub_7770+0x20: it reads argument 1+0x7, and argument 1 has 7 bytes (79 inputs), fuzz-cJSON_ParseWithLength/crashes/sub_7770+0x20-read.bin
blocks        cjson.so: 241 of 269, in the functions that it got to
runs          485484
inputs        1024 that run new code, in fuzz-cJSON_ParseWithLength/inputs. The next fuzz here starts from them
again         gander emulate cjson.so cJSON_ParseWithLength file:fuzz-cJSON_ParseWithLength/crashes/sub_7770+0x20-read.bin 7
note          one bug can have many places
```

It looks for new code in the libraries of the program too, and `blocks` has a line for each one. The libc and the other libraries of the system do not count.

The input can also be a file that the function opens: `gander fuzz files load_image text:photo.png --file photo.png=input`.

It uses half of the processors, and 8 at most, for one minute without `--seconds`. Still missing: checksums, and starting from a program that the debugger stopped.

On the screen, `m` emulates the function in the centre and asks for its arguments: `5 "hello" zeros:64`. The registers
and the stack are at the right, with what each value means, and `<` marks the next instruction. `s` runs one instruction,
`o` runs a call to its end, `w` runs until the function returns, `b` goes back, `c` runs until something stops it,
`t` runs until the selected row, and `d` stops it or closes the emulator. At an import that gander does not know, any of them asks what the import gives back.
The screen cannot change registers or memory yet.

## Debugging

`--debug` runs the program that is open, in a real process. gander talks with `gdbserver`, which can be in
another machine. It is a command that runs it, or `host:port`:

```sh
gander ./a.out --debug "ssh box gdbserver - ./a.out argument"
gander ./a.out --debug "ssh box sudo gdbserver --attach - 1234"
gander ./a.out --debug box:5000
gander ./a.out --debug "qemu argument"
```

`qemu` runs the program in QEMU, so it works on any computer with Docker or Podman, also with an ARM processor. gander builds
the image the first time. On Linux it can use bubblewrap instead ([ADR 0026](../adr/0026-run-with-bubblewrap.md)), and a Mac with Apple silicon has a virtual machine of its own ([ADR 0029](../adr/0029-run-in-a-machine-on-macos.md)). The program has no network. It can only read the folder of the program and the current one, but not
the home folder or the whole disk when gander starts there. It is not a safe place for malware. The libraries are those of Debian, or those of the first folder of `--libraries` that has the loader of the program. `rootfs/lib` works as `rootfs` does. When no folder has the loader, the libc is that of Debian, and `notes` says it. The program also gets the libraries that `libraries` finds in the other folders, so a folder with only `libpulse.so.0` is enough. A libc in such a folder is left out, because it only works with its own loader. Any
other server of the protocol of gdb works too, also one that says less than `gdbserver`.

`gander run` does the same without the screen, in one answer, which is what an agent needs:

```sh
$ gander run ./a.out --at parse --stdin input.bin --read rsi:8 -- argument
```

It gives the calls, the variables, the registers and the memory of each stop, and what the program wrote. As `break` in gdb, a
name stops after the first instructions of the function, when it has its arguments in place. An address stops exactly there.
`--read rip:20i` shows 20 instructions of the memory in the place of the bytes, as `x/20i $rip` of gdb. That is how to read code that the program unpacked.
`--read rdi:0x10000=code.bin --stops 1` writes the bytes to a file for other tools. On the screen there are at most 4096, because each one takes four letters.
A name that the program does not have, or only imports, is looked for in its libraries, so `--at malloc` and `--at libc:malloc` work.
glibc has many versions of `memcpy`, `strlen` and others, and chooses one for the processor when the program starts. For `--at memcpy`, gander asks the program which one it uses: it runs the function that chooses once more, before the first instruction of the program.
It only does so in a program that it starts, and never in one that somebody else runs. In a static program, `--at memcpy` sees the calls by name, and not those through a pointer. glibc runs `memcpy` and `memmove` with the same code, so a stop at one can be a call to the other, and `notes` says it.
The kernel gives `time` and `gettimeofday`, and no file has their code, so `--at time` only stops where the program calls it. `--if rdi==16`
leaves out the stops where it is not true. `u32[rsp+8]` is what is in memory there and `text[rdi]` the text: the type says the size and the sign, and
the brackets say memory, as in assembly. `u32(rdi)` would look like a conversion, so it is an error that says what to write, as is `edi<0`, which is never true. `--at syscall:connect` stops when the program calls the system, from any function and also in a
static program without names.

Our QEMU checks the condition of a breakpoint by itself, and gander only gets the stops where it is true ([ADR 0028](../adr/0028-check-conditions-inside-qemu.md)). So `--if rdi==500000` at a function that runs all the time
takes less than a second. gander looks at each stop for writes and calls of the system, and with another server.

`--at write:counter` stops at each write to a variable, and `--at write:0x7f3a10:8` at each one to 8 bytes of the process, such as the heap. The place can be a sum, such as `write:0x7f3a10+0x150:4`:

```
stopped  it writes counter
written  counter = 0x404080: 01 00 00 00 00 00 00 00 -> 02 00 00 00 00 00 00 00
calls    main+0x75  0x40126a
```

The first call is the instruction that writes, in any thread or process, also when the bytes stay the same. A write of the system, such as
the one of `read`, says which call did it. QEMU has no watchpoints in user mode. Ours looks at each write of the translated code only while somebody asks for
it, and a program with nothing but writes takes twice the time. With `gdbserver` the processor does it: it stops after the write, so the
address is the next instruction, other threads can write before it stops, and it does not see the writes of the system.

When a signal or the time stops the program, `threads` has the calls of the other
threads, which shows who waits for whom:

```
stopped  it was stopped, and it waits for 0x4040c0, which thread 13 has
threads  thread 13 waits for 0x404100, which thread 10 has: libc.so.6 < pthread_mutex_lock < sub_401520+0x3d
```

The address comes from the call `futex`, so it is there with any libc. Who has it is written inside the mutex, and gander only knows the one of
glibc. Another call has its name, as in `it is in the call read of the system`.

`--env NAME=value` gives it a variable, as a web server does for a CGI program. A program that uses the network talks with files:
`--serve 80=answer.http` answers it when it connects to 127.0.0.1:80, and `--send 8080=request.http` connects to it and shows its answer.
Both work with TCP and UDP: `run` waits until the program has the port, and Linux says of which kind it is. `udp:53=...` or `tcp:53=...` chooses one, for a server that has both.
With UDP the file is one packet, of 65507 bytes at most, and `--serve` sends it for each packet that comes. When nobody got the file, the last stop says it, because a silent run looks like a server that ignored the request.
The program is not root unless `--root` says it. Then it is root of the container, which has no network and can only read the folders, and it can change its user as in a real system.
A server never ends, so `run` ends it when it gave its answer, or closed the connection, and then waits for half a second without work.
One that takes long to answer still has all of `--seconds`.

A program can make other processes, as most servers do. `gander run` stops in all of them, and `process` says in which one. A
debugger has to choose between the program and its child (`follow-fork-mode` of gdb), and QEMU has the same limit. In the image, each
process has a connection of its own, and `relay.c` puts them in one. A new process gets the places to stop of the one that made it,
as with gdbserver.

A process can also start another program with `exec`. QEMU gives that to the system, which runs it without the debugger. Here
QEMU starts itself again with the new program and the same connection, and tells it as gdbserver does (`exec:`).
gander then forgets the old memory, and the places to stop wait until a process has their file again. The image has a shell for x86-64,
so `system("./worker")` stays in the debugger too. Programs of another processor run without it.

The relay is the first process of the container, so a program that sends a signal to all processes does not end it.

`gander run --record a.run` writes which code ran and how many times, and `gander ran` reads it. With two recordings it shows what is
not the same, which leads to the code that decides. `run` only has what needs the program alive, and everything else is a question to a
recording, as with `drcov` and Lighthouse. The file has its own format because the one of `drcov` has no number of times. In the image,
QEMU adds a counter to each block that it translates, in memory that all the processes share. So the numbers are exact, also
with threads and after `SIGKILL`. Node takes 40% more time with it. The offsets are those of the file, so it does not matter where a library was.

The recording also has the system calls, and `gander syscalls` lists them as strace does: `openat(AT_FDCWD,"/etc/server.key",O_RDONLY)` and
its result. Data that is in several pieces of memory is a list: `writev(1,["GET ","/index\n"],2)`. A call that never came back has no
result. When its 128 MB are full, the list says how many are missing. It does not say which function made the call, because that is most
times one of libc: `--at syscall:` gives all the callers.

`--read` takes the same places as `--at`, and registers: `--read counter`, `--read 0x4040:8` or `--read rsp+0x10:8`. An address of the file is the same place in a program that
the system moved, and any other number is an address of the process.

The image has QEMU 10.0.17 with one file for each of our changes in `src/debugger/qemu/patches` ([ADR 0016](../adr/0016-our-own-qemu.md)). Two threads that stop at the same moment take turns.
Without that they mix their answers, and gander waits for ever. The end of a process also has its turn. When gander steps one thread, only that one runs, as gdbserver does. A link to `/lib/libc.so.6` in the folder of `--libraries` stays in that folder.
The connection stays when a daemon closes all its descriptors. gander can ask for
memory that has nothing behind it, such as after the end of a file, which ended QEMU before. The memory of a program is under 47 bits, as on a real x86-64 computer,
because Go keeps other things in the bits over them. A program gets its own
`int3`, which gdb keeps, so its function for it runs. `ptrace(PTRACE_TRACEME)` still fails in QEMU, and a program can see the debugger with it.
Without `--at`, it stops at a signal, such as a crash, and then goes on: the next stop says if the signal ended the program or
if it has a function for it. After `--seconds` it says where the program was. The last stop has `notes` when a limit ended
the program, and for each place of `--at` where it never was.

`ctrl+d` asks for the same on the screen. A program that starts now stops at its entry point. The keys are those of
the emulator: `s`, `o`, `w`, `c`, `t` and `d`. A process cannot go back. `p` puts a breakpoint at a row, also for the
emulator, and `*` marks it. The keys of IDA and x64dbg do the same: `F2` breakpoint, `F4` to the row, `F7` one instruction,
`F8` over a call, `F9` continue, and `ctrl+F7` out of the function.

`s` always runs exactly one instruction, also when it goes to a library, as `stepi` in gdb. `w` goes back out, as `finish`.

The panel shows the calls of the thread that stopped, also through libraries. When gander does not have the file of a
library, it reads the rules for its calls from the memory of the process. A click goes to the code of a call, in
its own file. When gander does not find a library, it gets the file from the computer of the process, as gdb does, and
keeps it by its build ID for the next time. It does this only when the user goes to its code, because libc takes 15 seconds
through a slow network. gander asks where the library is only when that fails. The other threads have one line each, as in Binary
Ninja. A click on one shows its calls and registers, and then the keys step that thread. `s` runs only that thread, and
the other keys run all of them. The keys and the breakpoints work in
all the files, so the process can stop in libc. A breakpoint of a library that the process does not have yet waits
for a stop where it does.

Below the calls are the arguments and the local variables of the selected call, as in IDA and in the debuggers of editors. gdb needs
`info args` and `info locals` for the same. `]` and `[` go to another call and show its variables. A click opens a
variable with parts, and shows the memory of any other one:

```
Variables
  where = 0x10
▸ pair = { .first = 1, .second = 3.5 }
  ratio = 10.5
```

Only the variables of the blocks where the code is are there. A variable that changed since the last stop has another color. In
optimized code a value can be in registers, in several places, or only in the debug information. When a function lost one of its arguments, gander takes it from what
the caller gave, as gdb does with `@entry`. `(optimized out)` is a variable that the compiler removed. `(not saved)` is one that was in a
register that the next function could change: gdb shows what the register has now, which can be of another variable, and
gander shows it only when the debug information says that the variable is still there after the call. lldb never shows it.
The calls in a library have theirs too, when its file has debug information. The variables of functions that the compiler copied into another one are not there yet.
At the first instruction of a function that was not optimized, its arguments are still in registers, and the variables say
`(not set yet)`. gdb shows the old bytes of the stack there after `break *function`.

A click on a register or on a value of the stack goes to what it points to: code in the listing, and anything else in a
panel with the memory, below the code. The panel has the bytes that the program has now, in the regions of the system such as
`[heap]` and `[stack]`, and a click on a pointer in it goes to the next place. It stays there while the program runs, and the bytes that
changed since the last stop have another color. `escape` goes back, and from the first place it closes the panel. `alt+m`
opens it at the top of the stack. `ctrl+o` also takes `0x7ffe10` and `rsp+0x20`, and a number without `0x` is decimal, as in the options of `run`. While code runs, `h` shows the bytes that
the code or the variable has in memory, and not those of the file. A variable with a type
shows the value that it has now, and the title says `in memory now`. A pointer to something outside of the program, such as memory of `malloc`, goes to the panel
with the memory. The variables of a library have
their values of now too. The program can have its own copy of a variable of a library, such as `stdout`: then the value is the one of the copy, as in gdb,
because the library also uses that one. While the program runs, the title says `in the file`.
All of this also works in the emulator.

The program gets its signals, and the panel says which one stopped it, such as `SIGSEGV at 0x10`. A process that
ran before gander goes on alone when gander ends, without breakpoints. One that gander started ends with it.
There is no command for this yet, because an agent needs the permission of the user to run code in a real process.

`gander <file>` opens the screen. The screen asks the engine only for the rows around what it
shows, so it answers while the analysis of a large file still runs.

## Goals for speed

| What | Goal |
|---|---|
| Show the entry point of a file | under 200 ms |
| React to a key or click | under 16 ms |
| Search 100,000 symbols | under 50 ms |
| Analyze 10 MB | under 30 s |

## Technology

Bun, OpenTUI and React. Good parts of honk (omnibox, fuzzy matching, themes, key
handling, database versions) are copied and adapted. The engine runs in a Worker
and sends plain data to the screen. Early commands print JSON:
`gander functions ./a.out --json`.
