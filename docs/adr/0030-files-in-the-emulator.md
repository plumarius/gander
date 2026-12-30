# `emulate` and `fuzz` have files, and none is on the disk

`gander emulate ./a.out load_image text:photo.png --file photo.png=./photo.png` runs a function that opens a file. gander reads the file before the function starts, and the emulator keeps its bytes. What the
function writes stays there too, and `--get out.png=./out.png` copies it at the end. In `fuzz`, `--file photo.png=input` makes the file the input.

The emulator answers the system calls of Linux for these files: to open, read, write, move, describe, rename and remove them, `dup`, and `mmap` when the memory is private. The rule is the one of the rest of `emulate`:
**it answers only what it knows.** A path that nobody gave stops the function, and the answer says its name and how to give the file.

- When the answer is the same with and without the file, the function goes on. `fopen(name, "w")` empties the file, so gander makes an empty one.
- `--returns open=-2` is only for the paths that gander does not know, so it means "no other file is there". A call that can make the file then makes it. Musl calls `open`, and glibc calls `openat`, so a result for one of
  them is for both. The same goes for `stat`, `access`, `unlink` and `readlink` with their other names. A function of a static program that only has one of those names, and is not the one of a libc, is replaced as any other.
- Any other result, as `--returns open=-13`, is the answer for each path that gander does not know, and makes no file.
- `photo.png`, `./photo.png` and `/photo.png` are the same file, because the folder of the program is `/`.
- What the program removed is surely not there, so `open` then gives an error and does not stop.

## Considered options

- **The real disk, only to read.** The function could open any file of the user, a run would depend on the computer, and a fuzzer would run on files that nobody chose.
- **A folder that is the root of the program**, as Qiling does. The user has to make it, a file that is missing looks as one that does not exist, and the fuzzer would write a file at each run.
- **Files in our libc**, in the place of the system calls. A static program has its own libc and never calls ours. With the system calls, one answer is good for all.
- **An empty file, or an error, for a path that nobody gave.** The function would go on with an answer that gander invented. A fuzzer would then report bugs that no user can have.

## Consequences

- The files are a part of what goes back with the program: a step back takes back a write, and each run of the fuzzer starts with the same files. A copy of them costs nothing until something changes.
- The fuzzer changes only the bytes of its file between two runs. The constructors of the program run before that, and do not find the file.
- A file without a name lives while it is open, so names and contents are apart, and descriptors made by `dup` have one position.
- The program can close its input and its output, or send its output to a file.
- A descriptor that gander never gave comes from the user, as an argument or as a result. gander knows nothing about it, so the function stops there. One that the program closed, or -1, is an error, as on Linux.
  gander does not use the number of a result for its own files.
- Linux only looks at whole pages when it writes in the memory of a program. So a `read` that goes over the end of a block of `malloc` damages what is after it, and gives no error.
  In the emulator the program stops there, as at any other bad write. An address where the program has no memory gives the error of Linux (EFAULT).
- `statx` and `faccessat2` give "no such call", as on an old Linux. The libcs then use the calls of before.
- All files have the same date and the same permissions: all can read and write them, and nobody can run them.
- Folders, links and locks of files stop the function, and so does a path in `/dev`, `/proc` or `/sys` that nobody gave.
- `mmap` with `MAP_SHARED` works while nothing can write to the file. If it can, the function stops at the `mmap` or at the write, because the memory would have to change with the file.
- The files that the program writes can have 200 MB in all.
- The functions of Windows for files are not here yet ([ADR 0025](0025-emulate-programs-for-windows.md)). They will use these system calls.
