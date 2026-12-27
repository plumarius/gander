# gander

A terminal tool for reading, debugging and emulating binaries. It is at an early stage:
it reads files, emulates one function, and debugs programs on Linux.

- [What it does](docs/design/product.md)
- [Roadmap](docs/design/roadmap.md)
- [Decisions](docs/adr/)
- [Example: find what a Windows update fixed](docs/examples/windows-update.md)

## Try it

`bun src/app/main.ts ./a.out` opens the screen. The rest are commands. It opens x86-64 files for now: ELF and PE. Of the PDB of a PE file it only reads the names, when it is next to the file. Only programs for Linux can run or be emulated. Types, variables and lines of source come from DWARF. Add `--json` to get JSON.

```sh
bun src/app/main.ts info ./a.out
bun src/app/main.ts imports ./a.out --json
bun src/app/main.ts functions ./a.out
bun src/app/main.ts function ./a.out main
bun src/app/main.ts help function                              # each command has its own help
bun src/app/main.ts switches ./a.out
bun src/app/main.ts type ./a.out "std::string"
bun src/app/main.ts variables ./a.out main
bun src/app/main.ts ./a.out --crash asan.txt    # the screen, with the code of each call in a crash log
bun src/app/main.ts crash ./a.out core --libraries ./rootfs    # the calls of each thread in a core dump
```

`links` says which function of which library each import is. `--libraries` is where to look for them:

```sh
bun src/app/main.ts links ./rootfs/bin/httpd --libraries ./rootfs
```

On the screen, `--libraries` lets a click on a call to an import open its library.

In the folder of a project, which `gander project new` makes, `bun src/app/main.ts` without a file shows its files to choose one.

`--debug` runs a program on Linux step by step, through `gdbserver`:

```sh
bun src/app/main.ts ./a.out --debug "ssh box gdbserver - ./a.out"
```

`run` runs the whole program in QEMU, on any computer with Docker, and says where it stops:

```sh
bun src/app/main.ts run ./a.out --at parse --stdin input.bin -- argument
bun src/app/main.ts ./a.out --debug qemu    # the same on the screen, step by step
```

An LLM agent uses the same commands. `skill` prints the guide for it, and `skill setup` installs a skill for Claude Code that leads to the guide:

```sh
bun src/app/main.ts skill
bun src/app/main.ts skill setup
bun src/app/main.ts function ./a.out main    # all about one function, in one answer
```

The emulator is a small program in Rust that uses [Icicle](https://github.com/icicle-emu/icicle-emu). The functions of
libc that a program calls are those of [musl](https://musl.libc.org), which are here already (`src/emulator/libc`). Build the emulator once:

```sh
bun run build
bun src/app/main.ts emulate ./a.out parse_header text:hello 5
bun src/app/main.ts fuzz ./a.out parse_header input size    # many inputs, to find the ones that break it
```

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
| [musl](src/emulator/libc) | [MIT](src/emulator/libc/COPYRIGHT) |
| [The patches for QEMU](src/debugger/qemu/patches) | GPL 2 or later, the license of QEMU |
