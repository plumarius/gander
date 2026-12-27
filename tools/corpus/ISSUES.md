# Issues that the corpus found

What gander does wrong or does not do yet, with an example of each. The most important ones are first.
Take an issue away in the commit that fixes it, and add its file or its log to the tests.

## Wrong or missing results

### 23. Only declared types go from one function to another

Without debug information and without declarations, only the functions of libc have types, and gander deduces the type of
440 of the 42898 pointers that `types` measures (1%). A person can declare a few functions, and `spread` measures it: 116
declarations give 10420 of 37203 pointers their type (28%).

- What only libc or the debug information knows stays in its function. `struct tm *t = localtime(&now); print_date(t);`
  says nothing about `print_date`.
- `spread` counts 69 wrong types and 378 where one record starts with the other. Declaring a function that takes `void *` as
  one that takes `struct conn *` gives a wrong type to all its callers.
- The name of a C++ function gives its types only when the code proves that it is a method. `Shape &Shape::add()`, which gives back
  `this`, looks like a static function with a place for its result, so it has no type. Neither do methods of templates and of
  other libraries. `draw::line(Shape *)` has none when `draw` is a namespace, because it could be a static method.
  GNU ld takes the mark of hidden symbols away, so methods that it makes local have no type either.
- A record of a header gets only the functions of a class with its whole name: after `include shapes.h`, `struct Shape` is not `gfx::Shape`.
  Declaring `struct Shape` with its members works for both.
- Global variables do not take part. They would give less than 1% more.
- A disagreement stays until the declarations change, also when one of the two sides was a mistake that a later step corrects.

### 26. Some arguments of Go have no type

- A program of Go 1.16 or older has them all on the stack, and declared types only go through registers.
- A function can give back several values, and only the first one takes its type to the callers.
- Go 1.17 does not say which functions are assembly, so gander thinks that these take registers too. In `fzf` of Alpine 3.15 they are
  75 of 2408 functions, such as `internal/bytealg.IndexByteString`.
- `emulate` runs a function of Go, but cannot give it a string, a slice, an interface or an argument on the stack. The goroutine
  is all zeros, so a function that asks for memory, such as one that uses `make`, stops when it looks for its thread.

### 7. Programs of Go 1.0 and 1.1 have no names without symbols

Since Go 1.2, `.gopclntab` has the address and the name of each function, and gander reads it. Before, that section only
has lines. In `debian-wheezy/usr/bin/gofmt` (Go 1.0) gander finds 2428 of the 2430 functions, but not their names.
The section `.gosymtab` of these programs has them, and `strip` keeps it.

### 8. Valgrind in XML gives no stack

`valgrind --xml=yes` writes `<frame><ip>0x10920D</ip><fn>put</fn>...`, and gander only reads the text.

### 25. Without symbols, some code that the compiler moved away stays a function

gcc moves code that runs rarely, such as `parse.cold`, and gander puts it in its function when the name or the rules of the
stack show what it is. When the stack is empty there and the file has no symbols, it looks like a function that `parse` ends with.
This is so for 24 of 1522 parts in the corpus: 9 of 168 in `lighttpd`.

### 21. A value from two paths can have the type of only one

When a register has an `int *` on one path and something unknown on the other, gander says `int *`. Without that rule,
the measurement of `types` goes from 231 to 201 wrong types, but 3051 of 37323 pointers lose theirs, so we keep it.
gander could show that it is not sure.

### 22. The table of a switch without a check can be too long

When the compiler knows that the index is valid, the program does not compare it. gander then ends the table at the next
data that the code uses, and takes a few entries of something else. It is 5 of the 6225 switches of `switches`, all of
clang. The switch says `inferred` when this can happen.

### 24. `0pack` has 126 false starts without `.eh_frame`

That is half of those in the corpus, and they have several causes:

- About 51 are entries of `.cold` parts. Several functions jump to different places of one part, and each place counts as a function.
- About 21 run after an exception, such as `mov rbx, rax; jmp <a .cold part>`.
- About 16 are pieces that their own function reaches, but gander took them for functions first.
- Most of the others are where one of these false starts jumps to.

We tried this rule: code that writes `rbx`, `rbp` or `r12` to `r15` before it keeps the old value is not a function. `0pack` goes from 126
to 104, and no other file gets better. `gofmt` loses 32 functions, because Go does not keep those registers. So gander does not have the rule.

### 27. Without `.eh_frame`, a case of a switch can count as a function

`sigaction_handler` of `lighttpd_gcc17.0.0_O2` has a switch, and gander does not reach that function (`0x48d7a0`). So the table of the switch looks like a list of pointers to functions, and four of its cases behave like one:
they use no register that they did not get, and they leave the stack as it was. Two of them are aligned and were already wrong.

`debian-bookworm/usr/bin/python3.11` still misses 8825 of 2766311 bytes of code. We did not look for the cause.

### 28. Without `.eh_frame`, a function that gets a value in `rbx` counts as a part of the one before it

It is `0x4ea200` of `rizin/elf/analysis/pid_stripped`, which starts with `mov rsp, rbx`: it is where a new thread starts, and the
thread that made it gives it `rbx`. A C function never gets a value there, so for gander this is code that runs after an exception, or a loop.
gander shows the code, but as a part of another function.

## Object files

### 9. CREL relocations are not read

`clang -Wa,--allow-experimental-crel,--crel` writes them. gander says so, but `call g` has a wrong target.
The format is still experimental.

### 10. Some relocations are not done

They are the ones of the large code model (25 to 31) and of APX (44, 45, 47 to 50). gander reports them:
`gander did not do some: 1 of type 44`.

### 11. A compressed module must be unpacked first

Distributions have `loop.ko.zst` or `loop.ko.xz`, and gander says `the file format is not known`.
`unzstd loop.ko.zst` makes the file that gander reads.

## Small things

12. The first stack of a gdb log appears twice when the log has `thread apply all bt`: gdb writes the current frame when
   it opens the core dump, and again in its thread.
13. The user cannot say where the `.dwo` files are. gander looks next to the program, and in the folder of the build
    when the program is still inside it.

## What the corpus does not check

We broke the loader in 70 random places, and `check` saw 59 of them (84%). Most of the others change no result.

14. **The rest of the engine.** `types` only looks at pointers that the code uses, and nothing compares the places of the
    local variables with another tool. We did not break the engine on purpose to see if a test notices.
    Of the 222 types that are different with the types of the functions, we only looked at the most frequent ones.
15. **Core dumps.** The repo has one core dump, and the corpus has few. We compared 83 of nine Linux systems with gdb
    by hand (gcc 4.4 to 16). The calls inside libc were only compared on Debian 12, because the others need its files.
16. **Logs that we did not make**: KASAN and lockdep of the kernel, UBSan with a stack, and the list of calls that glibc before 2.26 writes.
17. **Code that no file runs**: eight DWARF tags (`DW_TAG_set_type` and others, see `census/explanations.json`), the count
    in the old hash table, the extended number of the section with names, and a library of a core dump whose first
    segment is not at 0.
18. **Processors and systems**: gander only opens x86-64 ELF, so the corpus has almost nothing else. PE and Mach-O
    need their own files when gander reads them.
