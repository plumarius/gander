# Values in the notes of the code

A conditional jump says what must be true for it to happen, and a call says what it gives to the function:

```
0x1854  call 0x53b0                         ; fread(&var_148, 1, 3, stdin)
0x1859  cmp rax, 3
0x185d  jne 0x193e                          ; if fread()@1854 != 3
```

A value has the shortest text that gander knows: the name of its variable, how the code made it, or the register that has it at that line.

- `strlen()` is what that call gave back. With several calls to the same function, `fread()@1854` has the last 4 digits of the address of the call.
- `arg1` is the first argument of the function that you read, when it has no name.
- `u8[rbx + 1]` is the byte that the code read there, and `i8` one with a sign. The program can have written another one since.
- `eax*32` is a computation of 4 bytes, because `eax` has 4. `u32(...)` is around such a value inside of one with 8, and `u8(eax)` is only its lowest byte.
- `signed` and `unsigned` say how the jump compares, when that can change the answer.
- `MEM_COMMIT | MEM_RESERVE` is a number whose type, an enum, has names for it. A number stays when the enum has no name for a part of it.
- `?` is an argument that gander does not find, such as a number with a fraction. `...` means that the function can take more.

`table-0x8[...]` counts from 8 bytes before `table`. A plain number such as `mov eax, 0x4000000` never gets the name of a variable around it: it
can be there by chance.

A function without a signature has the arguments that its code reads. One that it never uses is not there, so there can be fewer than in
the source. Declare it to see all of them: `gander skill types`. In a program for Windows, `?` keeps the place of one that is not read, because it can
be a number with a fraction, and the ones on the stack are not there.

A jump without `if` means that gander has no words for it. Read the instruction that writes the flags before it.
