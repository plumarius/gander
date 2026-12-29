# A real bug, from the program to its cause

[stb_image](https://github.com/nothings/stb) reads images, and many programs have a copy of it. CVE-2023-45661 is a bug in how it reads a GIF with more than one frame: it copies
pixels from memory that is not of the image. This page finds the bug without the source.

| | |
|---|---|
| Bug | [CVE-2023-45661](https://www.cve.org/CVERecord?id=CVE-2023-45661), found by the GitHub Security Lab |
| With the bug | stb_image 2.28 |
| Without it | stb_image 2.34 |

The outputs are real. `...` is where we left lines out.

## Build the program

[build.sh](stb-gif/build.sh) downloads the two versions of stb_image and compiles [a small program](stb-gif/frames.c) with each one. It needs `curl` and [zig](https://ziglang.org),
and works on Linux and macOS. Run it in an empty folder:

```sh
/path/to/gander/docs/example/stb-gif/build.sh
```

```
$ gander run frames-2.28 --stdin good.gif
stopped       it ended with 0
output        2 frames of 4 x 4
```

The programs have no debug information. Only `main` and the public functions of stb_image have names, as in a library. The addresses here are those of zig 0.17.1, and another version can
give others.

## 1. Find the function

```
$ gander functions frames-2.28 --limit 1000 | grep -i gif
0x1005c80  stbi_load_gif_from_memory                     code  1501   1     36     0         0              -
```

Its arguments are in the documentation of stb_image: the bytes, their size, five pointers for results, and the number of channels to give back.

## 2. Fuzz it

`input` and `size` are the bytes that change. `zeros:8` and `zeros:4` are memory for the results, and `0` keeps the channels of the file:

```
$ gander fuzz frames-2.28 stbi_load_gif_from_memory input size zeros:8 zeros:4 zeros:4 zeros:4 zeros:4 0 --seed good.gif --seconds 20
places
  sub_10187e0+0x217: it reads 0x7f80000001c0 (malloc), 16 bytes after the 64 bytes that malloc gave and that are free already (36 inputs), ...
  sub_10187e0+0x22e: it reads 0x7f8000000336 (malloc), right after the 70 bytes that malloc gave (2 inputs), ...
...
runs          158887
```

The inputs are random, so your numbers are others. We ran it four times, for 10 or 20 seconds, and `sub_10187e0+0x217` was there each time. The answer also says where the input is,
in `fuzz-stbi_load_gif_from_memory/crashes`.

Your input is not the same as ours. To get the same numbers as below, make this one, which is `good.gif` with one other byte. [The cause](#the-cause) says why that byte is enough:

```sh
cp good.gif bad.gif
printf '\015' | dd of=bad.gif bs=1 seek=59 conv=notrunc
```

## 3. Look at the bad read

The program does not crash with this file, so nobody would see the bug:

```
$ gander run frames-2.28 --stdin bad.gif
stopped       it ended with 0
output        2 frames of 4 x 4
```

`--at bad-read` stops at the first read outside of the blocks of `malloc`:

```
$ gander run frames-2.28 --stdin bad.gif --at bad-read --stops 1
stopped       it reads 4 bytes at 0x1123360, right after the 16 bytes that malloc gave
address       0x10189f7
block         0x1123350, 16 bytes, given to sub_10187e0+0xfe
calls
  sub_10187e0+0x217  0x10189f7
  stbi_load_gif_from_memory+0x35e  0x1005fde
  main+0x53  0x1008c23
  ...
registers
  rax = 0x0
  rcx = 0x1123360
  ...
```

This is the code there:

```
$ gander function frames-2.28 sub_10187e0 --limit 700
  ...
  0x10189ed  cmp byte ptr [rdi + rax], 0
  0x10189f1  je 0x10189ff                                ; if u8[u64[arg2 + 0x18] + rax] == 0
  0x10189f3  mov rdi, qword ptr [r14 + 8]
  0x10189f7  mov r8d, dword ptr [rcx + rax*4]
  0x10189fb  mov dword ptr [rdi + rax*4], r8d
```

A loop copies pixels of 4 bytes from `rcx`. `rax` is 0, so it is the first pixel, and the pointer was already wrong before the loop. `rcx` is the fourth argument of the function.

## 4. Find who made the pointer

The calls say that it comes from `stbi_load_gif_from_memory+0x35e`:

```
$ gander function frames-2.28 stbi_load_gif_from_memory --limit 500
  ...
  0x1005f5a  call 0x101f7b0                              ; import realloc(rdi, u32(r12d * ecx))
  0x1005f5f  mov qword ptr [rbp - 0x30], rax             ; var_38
  ...
  0x1005fb9  shl r13d, 3
  0x1005fbd  movsxd rax, r13d
  0x1005fc0  mov rcx, rbx
  0x1005fc3  sub rcx, rax
  ...
  0x1005fde  call 0x10187e0                              ; sub_10187e0(&var_158, &var_89c8, arg_8, var_38 - i32(eax))
```

The note of the call has the bug. `var_38` is the block that `realloc` gave, with the pixels of all the frames, and the fourth argument is `var_38 - i32(eax)`. That is **before** the start of the block.
A stop at the call shows the numbers:

```
$ gander run frames-2.28 --stdin bad.gif --at 0x1005fde
...
registers
  rax = 0x80
  rbx = 0x11233e0
  rcx = 0x1123360
  ...
  r12 = 0x40
```

The block starts at `0x11233e0`. A frame has 4 x 4 pixels of 4 bytes, which is `0x40`, and the code goes back two frames: `0x11233e0 - 0x80 = 0x1123360`. That is the address of the bad read.

## The cause

A frame of a GIF can say "after me, put back what was there before". For that, the function needs the image of two frames ago. The source of 2.28 says:

```c
two_back = out - 2 * stride;
```

`out` is the start of all the frames, and not the end of the last one. The right pointer is `out + (layers - 2) * stride`. With two frames, that is `out`.

`bad.gif` has `0x0d` in byte 60, and `good.gif` has `0x09`. Bits 2 to 4 of that byte say what to do after the frame, and they go from 2, "put the background", to 3, "put back what was there
before". Only 3 uses the pointer. The inputs of the fuzzer have other colors and sizes too, but in the one that we looked at, putting back this byte was enough to take the bad read away.

Somebody who chooses the size of the image also chooses how far before the block it reads. The pixels that it copies can end in the image that the program gets, so this can leak memory.

## The fix

The same file does no bad read in 2.34, where the function does not calculate this pointer any more:

```
$ gander run frames-2.34 --stdin bad.gif --at bad-read
stopped       it ended with 0
output        2 frames of 4 x 4
notes         it did not read next to a block of malloc, or in one that is free
```

One minute of the same `fuzz` finds nothing in 2.34 either. That does not say that it has no bugs: 299 of 478 blocks ran.

## Sources

- [Advisory of the GitHub Security Lab](https://securitylab.github.com/advisories/GHSL-2023-145_GHSL-2023-151_stb_image_h/)
- [The line in the source of 2.28](https://github.com/nothings/stb/blob/5736b15f7ea0ffb08dd38af21067c314d6a3aae9/stb_image.h#L7021-L7022)
