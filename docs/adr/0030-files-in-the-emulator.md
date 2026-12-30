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

## Programs for Windows

The functions of Windows for files are ours ([ADR 0025](0025-emulate-programs-for-windows.md)) and use these system calls, so `--file`, `--get`, `--returns open=-2` and `fuzz` work as for Linux.
They are three layers, each one on the one before, as in Windows: the HANDLEs of the system (`CreateFileW`), the numbers of the C library (`_open`), and its streams (`fopen`).

- **The names follow the rule of Windows.** `C:\Foto.png`, `foto.png` and `.\FOTO.PNG` are the same file: the current folder is `C:\`, both bars are the same, and so are `A` and `a`. Only the letters of ASCII change,
  because the real table is a part of each disk. `paths.rs` has this rule and the one of Linux, and the C code gives the name as the program wrote it, so the answer says it that way too. A name that
  Windows changes or gives another meaning stops the function, such as `NUL`, `a.txt.` or `a.txt:b`. `..` stays in the drive, so `D:\..\a.txt` is `D:\a.txt`, and never a file of `C:`.
- **A HANDLE is not a number of the C library.** A program that uses one as the other gets the error that Windows gives, and not the file of another.
- **A `FILE` has an address where there is no memory.** `stdout` is `__iob_func` and 48 bytes, which programs compute themselves. A program that looks inside of a `FILE` stops at that instruction,
  because the C library of Windows changed what is there between versions. The streams are not those of musl: `ftell`, `ungetc` and the buffer have other rules in a text of Windows.
- **A text has `\r\n` in the file and `\n` in the program**, and Ctrl-Z ends it. Real programs forget `"rb"`, and then they read other bytes. `ftell` stops where the manual does not say the number, such as in a file with `\n` alone.
  What goes to the terminal has no `\r`, because the user reads it here.
- **`CreateFile` can say that another handle has the file.** The share mode is one of the most common reasons for an error in Windows, so gander checks it.
- **A file can be memory** (`CreateFileMapping`), as a copy. When something would have to change both, the function stops at that write. It also stops when it deletes or replaces such a file,
  or asks for more access to the memory than it has, because the manual does not say what happens.
- **`FILE_FLAG_OVERLAPPED` stops at the first read or write**, and not at `CreateFile`: HarfBuzz opens all its files with it, and then only maps them.
- `CREATE_ALWAYS` over a file that was there works, but `GetLastError` then gives 0 and not 183 (ERROR_ALREADY_EXISTS), because the system call does not say if there was a file.
- The dates are the first second of 2026, and the disk always has the same number.
- A wrong argument gives its error, as in a program with its own handler. Without a handler Windows ends the program there.
- Folders, `FindFirstFile`, `CopyFile`, `SetFileTime` and `fscanf` are not here, so the function stops at them.

Everything comes from the manuals of Microsoft. Nothing was compared with a real Windows yet.
