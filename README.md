<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo/gander-logo-dark.svg">
    <img alt="gander: Take a proper gander." src="docs/assets/logo/gander-logo.svg" width="320">
  </picture>
</p>

# gander

> It's not propaganda, it's a proper gander at your binaries.

A terminal tool for security researchers, and their LLM agents, to read, debug, emulate and fuzz programs without
their source. It shows assembly with names, types and meanings. It never changes the file.

![The code of parse_record at the call to memcpy that broke the heap, next to the calls of an ASan log](docs/example/crash.png)

It is at an early stage. It opens x86-64 files: programs, libraries, objects and kernel modules of Linux (ELF), and
programs, libraries and drivers of Windows (PE), with the names of the PDB next to them. `emulate` and `fuzz` take both,
and `run` only programs for Linux. It does not decompile, and [that is a decision](docs/adr/0001-no-decompiler.md).

## When to use gander

Use gander when you want one tool to read, debug, emulate and fuzz a program from the terminal. You and an agent use
the same commands, and your names and types appear in all of them.

Use another tool in these cases:

- **You want to read C.** Ghidra, IDA and Binary Ninja have a decompiler, and gander shows assembly.
- **The program is not for x86-64 Linux or Windows.** gander does not open programs for ARM or macOS.
- **You want to debug a program on Windows.** gander reads, emulates and fuzzes it, but `run` and `--debug` are for Linux.

We measured gander with an agent, Claude Opus 5.6, which solved the same kind of exercises with gander or with the usual
tools, such as Ghidra and gdb. It solved [73 of 80 trials with gander and 53 of 55 with the usual tools](docs/design/benchmark.md#what-we-know-so-far).
gander is not faster in general: it was slower in four of [the five new exercises of round 3](docs/design/benchmark.md#round-3-the-new-version-and-five-new-exercises).

## Install

gander runs from its source, with [Bun](https://bun.sh):

```sh
git clone https://github.com/plumarius/gander.git
cd gander
bun install
bun link           # makes the command gander
gander ./a.out     # opens the screen
```

Some commands need more:

| For | You need |
|---|---|
| `emulate` and `fuzz` | [Rust](https://rustup.rs), and `bun run build` once |
| `run` and `--debug qemu` | Docker or Podman, and the first run downloads an image of about 9 MB. On Linux, [bubblewrap is enough](#run-without-docker), and a Mac with Apple silicon needs nothing |
| `declare` and `include`, for types in C | [zig](https://ziglang.org) 0.13 or newer in the `PATH` |

### Run without Docker

On a Mac with Apple silicon, `gander run` starts a small virtual machine of its own for each program, and the package for macOS has its files. When gander runs from its source, this makes them, and it needs
the command line tools of Xcode. With `sudo`, gander uses Docker.

```sh
bun tools/qemu/machine.ts
```

On Linux, `gander run` can use [bubblewrap](https://github.com/containers/bubblewrap) (`sudo apt install bubblewrap`) in the place of Docker. It works on x86-64 and ARM64, and in WSL2. The program is isolated in
the same way. It needs the files of the image in `src/debugger/qemu/unpacked`. The package for Linux has them. When gander runs from its source, this makes them on a computer with Docker, for a Linux with the processor `amd64` or `arm64`:

```sh
tools/qemu/unpack.sh amd64 unpacked     # then copy the folder
```

Ubuntu 24.04 lets only known programs isolate others, and gander says it. To allow bubblewrap for all the users of the computer:

```sh
sudo tee /etc/apparmor.d/bwrap <<'END'
abi <abi/4.0>,
include <tunables/global>
profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
}
END
sudo apparmor_parser -r /etc/apparmor.d/bwrap
```

Without that, `sudo gander run` works too, and the program is still your user. `--root` always needs `sudo`, because only root can give the program more than one user.

A newer Ubuntu has a profile of its own for bubblewrap, in `/etc/apparmor.d/bwrap-userns-restrict`. With it, `gander run` works without `sudo` and without these steps. Only `--root`, `sudo` and the ports
under 1024 do not. For those, take it out before the steps above:

```sh
sudo ln -s /etc/apparmor.d/bwrap-userns-restrict /etc/apparmor.d/disable/
```

## One bug, five commands

[records.c](docs/example/records.c) reads records from stdin: a kind, a length and a name. The name has room for 16
bytes, and nothing checks that. The outputs below are real, and some are shortened. To follow them, compile it on Linux:

```sh
gcc -g -Og docs/example/records.c -o records-1.0
gcc -g -Og -DFIXED docs/example/records.c -o records-1.1
printf '\001\005hello\002\005world' > good.bin
printf '\001\100%064d' 0 > bad.bin
```

**Read a function.** Its signature, who uses it, what it calls, and its code with notes:

```
$ gander function records-1.0 parse_record
signature     int parse_record(const uint8_t *input, size_t size, record *out)
usedBy        call main+0x74
calls         import void *memcpy(void *restrict dest, const void *restrict src, size_t n)
code
  ...
  0x401184  mov byte ptr [rdx], al                      ; out->kind
  0x401186  mov byte ptr [rdx + 1], bl                  ; out->length
  0x401189  lea rsi, [rdi + 2]                          ; &input[2]; src
  0x40118d  lea rdi, [rdx + 2]                          ; &out->name; dest
  0x401191  mov rdx, rcx                                ; n
  0x401194  call 0x401060                               ; import memcpy
```

**Fuzz it alone.** gander gives the function many inputs in an emulator, without a harness and without the source.
`zeros:18` is memory for the 18 bytes of a record:

```
$ gander fuzz records-1.0 parse_record input size zeros:18 --seed good.bin --seconds 10
places        parse_record+0x2e: memcpy writes argument 3+0x12, and argument 3 has 18 bytes (23589 inputs), ...
blocks        records-1.0: 8 of 8, in the functions that it got to
runs          3595238
```

**Run the whole program,** and stop at the first write outside of a block of `malloc`:

```
$ gander run records-1.0 --at bad-write --stdin bad.bin
stopped       it writes 48 bytes at 0x4062c2, right after the 18 bytes that malloc gave
block         0x4062b0, 18 bytes, given to main+0x33
calls
  memcpy/memmove  0x1643c0
  parse_record+0x2e  0x401194
  main+0x74  0x401228
  ...
```

It can also stop at a function, a system call, or a change of a variable, only when a condition is true.
It runs in QEMU inside a container, so it works on a Mac too.

**Start from a crash.** This opens the screen at the top of this page. `gander crash` prints the same calls:

```sh
gcc -g -Og -fsanitize=address docs/example/records.c -o records-asan
./records-asan < bad.bin 2> asan.txt
gander records-asan --crash asan.txt
```

It reads logs of ASan, Valgrind, gdb, systemd, glibc and the Linux kernel, and core dumps.

**Compare two versions,** to see what an update fixed:

```
$ gander changes records-1.0 records-1.1
change   kind      old                    new                    note
changed  function  0x401166 parse_record  0x401166 parse_record  New check: cmp rax, 0x10 (ja). 25 of 27 instructions are the same, and 6 new
```

[These examples](docs/examples/README.md) do the same with eleven updates of Windows.

[This page](docs/example/stb-gif.md) finds a real bug, CVE-2023-45661 of stb_image, without the source: from the fuzzer to its cause.

## What else it does

- **Names without symbols:** `gander learn` learns the functions of a library, and `inside` says which libraries are
  inside of a static program. `classes` finds the classes of C++.
- **Search:** `strings`, `uses` and `offset` find the code that uses something. `routes` says how data from outside, such
  as from `recv`, gets to a function.
- **Your notes:** rename, comment, mark, declare types in C, and correct what the analysis got wrong.
- **Projects:** `gander project new` keeps many files together, such as those of a firmware image. Your notes move to
  the next version of a file. With `--libraries`, a call to an import leads to its library.
- **Debugging on Linux:** `gander ./a.out --debug "ssh box gdbserver - ./a.out"` runs the program there, step by step.

`gander help` lists all the commands, and `gander help run` has the options and examples of one.

## For agents

An agent has the same commands as you, and `--json` gives the answers as JSON. This installs a skill for Claude Code:

```sh
gander skill setup
```

For another agent, `gander skill` prints the guide.

## Design

[What it does](docs/design/product.md) - [Roadmap](docs/design/roadmap.md) - [Decisions](docs/adr/) - [Glossary](GLOSSARY.md)

The emulator uses [Icicle](https://github.com/icicle-emu/icicle-emu), and the functions of libc that a program calls in
it are those of [musl](https://musl.libc.org).

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to set up, test, and send a pull request. Everyone follows the
[code of conduct](CODE_OF_CONDUCT.md). Report a security problem [in private](SECURITY.md).

## License

[MIT](LICENSE). Some parts come from other projects and keep their own license, which is next to them:

| Part | License |
|---|---|
| [Capstone](src/decoder/capstone) | [BSD](src/decoder/capstone/LICENSE.TXT) |
| [The demangler of LLVM](src/loaders/names/demangler) | [Apache 2.0 with LLVM exceptions](src/loaders/names/demangler/LICENSE.TXT) |
| [The reader of debug information](src/loaders/debug/reader), which has gimli and ms-pdb | [See its file](src/loaders/debug/reader/LICENSE.TXT) |
| [The processors of Ghidra](src/emulator/icicle/processors) | [Apache 2.0](src/emulator/icicle/processors/LICENSE) |
| [The types of Windows](src/engine/signatures/windows-x86_64.elf), from windows-rs, phnt and MinGW-w64, and [names of its functions](src/loaders/pe/numberedNames.json), from pefile | [MIT and ZPL 2.1](src/engine/signatures/windows-LICENSE.txt) |
| [musl](src/emulator/libc) | [MIT](src/emulator/libc/COPYRIGHT) |
| [The patches for QEMU](src/debugger/qemu/patches) | GPL 2 or later, the license of QEMU |
