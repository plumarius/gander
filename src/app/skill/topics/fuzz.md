# Find inputs that break a function

`fuzz` runs one function in the same emulator thousands of times each second, each time with other bytes, and keeps the inputs that get to new code.
It is for a function that takes bytes from outside: a parser, a decoder, a message handler. `input` is where the bytes go, `size` is how many there are, and the
other arguments are those of `emulate`:

```sh
gander fuzz ./a.out parse_header input size --seed good.bin           # one minute. A good input to start from helps a lot
gander fuzz ./a.out decode input size zeros:4096 4096 --seconds 300    # it also writes to 4096 bytes
gander fuzz ./a.out load_image text:photo.png --file photo.png=input --seed good.png     # the function opens a file, and the file is the input
gander fuzz ./a.out set_name text --returns getppid=5                   # text is input with a zero at the end
```

```
places        parse_value+0x4c: it reads data+0x2c, and data has 44 bytes (212 inputs), fuzz-parse_header/crashes/parse_value+0x4c-read.bin
blocks        a.out: 410 of 655, in the functions that it got to
again         gander emulate ./a.out parse_header file:fuzz-parse_header/crashes/parse_value+0x4c-read.bin 44
```

- One bug can stop the function at many places, and two bugs at one. Read the code at each place before you count bugs.
- `again` runs one input alone, so you see it for yourself. gander did it already for each place.
- New code in a library of the program, such as `libpng16.so`, is worth an input as much as in the program, and `blocks` has a line for each one that ran. The libraries of the system, such as the libc, do not count.
- No place is not a proof that there is no bug. When few `blocks` ran, give a better `--seed`, or see `unfinished`.
- `unfinished` is where the function needs something that is not here, or more than 200 MB. The code after it did not run. A file that nobody gave is there too: give it with `--file notes.txt=./notes.txt`, or say with `--returns open=-2` that it is not there. `--libraries ./lib` gives the libraries of the program, and `--returns` answers for a missing function.
- An exception of C++ that goes out of the function is not in the answer, because a caller can catch it.
- The other arguments are yours. A bug that only happens because one of them is wrong, such as a buffer that is too small, is not of the program.
- What it finds is in the folder `fuzz-<function>`, here, and the next `fuzz` of that function starts from there. After a fix, run it again.
- It does not work out checksums, and an input always starts from a new program: it does not find what needs two calls.
