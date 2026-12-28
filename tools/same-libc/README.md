# The same as glibc

A program of glibc that runs in `emulate` gets the functions of the libc of gander, which is musl with changes
([ADR 0024](../../docs/adr/0024-emulate-with-libraries.md)). This tool finds where they give another result.

Each case calls one function with many values and prints what it gives. The same program runs in two places: in a container with
glibc 2.41, and in `emulate`, one case at a time. Then the lines are compared.

```sh
bun tools/same-libc/main.ts check              # all of them, in about 20 seconds. It needs Docker, and `bun run build`
bun tools/same-libc/main.ts show mktime        # the lines that are different
```

`known.json` has the functions that are still different, how many lines, and why. `check` fails when there are more.

## Add a function

Write a `TEST(name)` in the file of `cases/` with the functions like it. Print each value next to its result, so that a line says alone what is wrong:

```c
TEST(strtol) { EACH(i, NUMBERS) printf("%s %ld\n", NUMBERS[i], strtol(NUMBERS[i], 0, 0)); }
```

Do not print addresses, or memory that the function did not write.

## Fix a difference

The changes are in `src/emulator/libc/glibc`, one file for each kind of function. `glibc_strtol` is what a program gets as `strtol`, and
`__real_strtol` is the one of musl. Write them from the manual and from what the container prints, never from the code of glibc, which has
another license. Then run `sh src/emulator/libc/build.sh`.

When a difference stays, and a program can meet it without knowing, call `gander_note("mktime: ...")` where the function sees such a value.
`emulate` then prints that text in `note`. Do not call it for all values: a note that is always there says nothing.
