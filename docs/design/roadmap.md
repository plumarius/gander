# Roadmap

The work is in the [issues](https://github.com/plumarius/gander/issues), in one [milestone](https://github.com/plumarius/gander/milestones) for each goal. This page says the order and the reasons.

## Now

1. [First release](https://github.com/plumarius/gander/milestone/1): install gander with one command, and `gander run` on Linux without Docker. We publish our QEMU, so nobody has to build it.
2. [Compare two builds of a DLL](https://github.com/plumarius/gander/milestone/2) of Windows: names from PDBs, and the functions with a new feature flag first
   ([ADR 0023](../adr/0023-formats-systems-and-processors.md)).

[Not now](https://github.com/plumarius/gander/milestone/8): running or debugging programs for Windows, the kernels of Windows and Linux, Mach-O and ARM64.

## All the work

1. **Spikes.** Requests and discovery (done, `spikes/evaluator`), Capstone (done,
   `spikes/instruction-decoding`), Icicle (done, `spikes/emulator`), reading PDB and DWARF (done,
   `spikes/debug-information`), other formats (done, `spikes/formats`), and ntoseye.
2. **First version, one thin slice.** A project with one image, ELF x86-64, DWARF, the listing, the omnibox,
   types for libc, types that spread inside a function, and emulation of one function.
   The command line and its skill for agents are part of it.
3. **Projects with many images**: a click on an import, or on a call of a crash log, goes to the right library
   (done).
4. **Linux debugger**, through `gdbserver` in a virtual machine. Done: steps, breakpoints, registers, the stack and the
   calls of each thread, in the program and its libraries. The memory of the process is below the code. A core dump has
   the same panels. The variables of the program show their value of now, also the local ones of each call. Missing: the
   variables of functions that the compiler copied into another one.
5. **QEMU user mode**, to debug a Linux program without an x86-64 machine. See [QEMU](#qemu).
6. **Windows.** PE x86-64, PDB, then processes and the kernel.
7. **Kernel of Linux**, live, through QEMU system mode. It shares the list of modules and the processors with the
   kernel of Windows. See [QEMU](#qemu).
8. **Mach-O ARM64**, with the dyld shared cache. Finding functions and spreading types work on the operations that the
   decoder gives, so most of that code can stay. These parts only know x86-64: `src/decoder/capstone/decode.c`, the
   registers and the arguments of a call (`values.ts`, `state.ts`, `convention.ts`, `goConvention.ts`, `variables.ts`), and the types of
   libc. The tables of a switch often have entries of 1 or 2 bytes on ARM64, and `jumpTable.ts` only takes 4 and 8.

After the first version, work for crashes and manual auditing goes before other new
features. See [Workflows for security research](research-workflows.md).

Before Windows came the [declared types](#declared-types), and then the [stack frame](#stack-frame). Both are done.

Corrections by hand are done: a function never returns, a function starts here or does not, and the targets of a jump
([ADR 0020](../adr/0020-corrections-by-hand.md)). Missing: a way to tell gander the targets of a computed call, such as `call rax`, when it does not find them.

Later: recovery of structs, scripts in TypeScript, dSYM, `.gnu_debugdata`, Go metadata, Objective-C and Swift.

Classes of C++ are done for what the compiler writes for `dynamic_cast` and exceptions. Missing: which class an object in a register
is, so that a call through its table has a target, and the names of virtual functions from a base class in another library.

## Declared types

The user or an agent says a type in C, and gander takes it to the other functions.

1. Declare types and functions, and spread them in one binary. Done: [ADR 0003](../adr/0003-types-from-constraints.md) and
   [ADR 0013](../adr/0013-types-in-c-from-a-compiler.md).
2. Import the headers of a library, and show which header each type came from. Done. Missing: names of C++
   do not match.
3. Name a member of a struct from the listing. Done. Missing: members inside a union or inside a member without a name.

## Stack frame

Done. `follower.ts` knows how far `rsp` is from its value at the start of the function, and which value is in each place
of the stack. `gander frame`, the listing and `ctrl+k` show it.

1. The distance is the same as in `.eh_frame` in 1096422 instructions of the corpus, another one in 862, and not known in
   49: `bun tools/corpus/main.ts stack`.
2. It is lost after `alloca`, and where two paths meet with different ones. `stack` counts each cause.
3. A place without a variable is `var_18`, 0x18 bytes under the return address, as in Binary Ninja and Ghidra. IDA counts
   from `rbp` when the function has it, so its number can be 8 less. In six programs of the corpus without their debug
   information, 1473 of 1480 variables start at a place that gander finds.
4. No tool knows the size of a buffer that the code only takes the address of. gander shows the bytes until the next place.
5. The arguments of a call that are on the stack have their names and types inside a function.

Missing: a user cannot name a place of the stack.

Declared types go to other functions only through registers, and we keep it so. In the corpus, 171 of 9296 parameters that
point to a record are on the stack. With all of them declared, 203 of 54963 uses of a pointer to a record would get a type
that they do not have now (0.4%), and 169 of these are parameters in `libstdc++`.

A write through a pointer that is not known does not change what gander remembers of the stack, so a value can be old.
We tried to forget the places whose address the code gave away: `types` counts
as many wrong types as before, and 3 pointers lose theirs, so we keep it.

## QEMU

QEMU has a server for the protocol of gdb, so it is one more target of `--debug` and not another engine. Icicle stays
the emulator for one function. A trial on 2026-12-24 with QEMU 8.2 (user) and 11.1 (system) found this work.

**User mode** works: `gander run` and `--debug qemu`. It starts QEMU in a container, and stops a program that runs with a signal,
because QEMU does not look at its connection then. Missing:

- With `host:port`, gander cannot send that signal, so `d` says that the program does not stop, and the next `d` ends it.
- The processes that the program makes with `fork`, on the screen. `gander run` stops in all of them.
- QEMU 8.2 has a bug: it ends when gander asks for the regions of memory. The image of gander has 10.0, which answers.
- Say on the screen that the image is being built. Only the command says it.
- A call that waits, such as `pause`, comes back with `EINTR` when gander stops the program. Linux starts it again, so the program does not see a debugger.
- What `sendmsg`, `recvmsg` and `readv` move, in `gander syscalls`. They only show addresses, and `read` and `write` show the data.
- `--set` for `run`, to change a register or memory at a stop, as `emulate` has it for a variable.
- Code that the program unpacks in memory is not in a recording.
- Mark the code that ran on the screen, from a recording.
- Conditions (`--if`) and functions of libraries on the screen. Only the command has them.
- Stop at `memcpy` and others with many versions in libc. gander has to ask the program which one it uses.
- `exec` with `gdbserver`, which says it only when the debugger asks for it. The QEMU of gander says it always.
- In a diff of `changes`, a block that the compiler moved inside of its function is there as old and as new lines.
- Variables, `--serve` and `--send` on the screen. Only the command has them.
- Give the changes to QEMU that others need too: links that stay in the folder of `-L`, and threads that stop at the same moment (its issue 2465).
  A person has to write them, because QEMU does not take large changes that an LLM wrote.
- Steps back for programs, with `rr replay`, which has the same protocol.

**System mode**, `qemu-system-x86_64 -kernel bzImage -s -S`. The trial only ran the BIOS, so try a real kernel first:

- Open `vmlinux` without `auxv`, and find how far KASLR moved the kernel.
- Show the processors in the place of the threads.
- Find the modules that are loaded, and their addresses.
- Step back when the target offers `ReverseStep`. It worked with a recording (`-icount rr=replay`).

Later: other processors, such as ARM64 and MIPS, when gander can read their code.

## Debug information

DWARF and PDB fill one model: functions, types, lines and variables, each with its
origin. A record that we do not understand is kept as raw bytes with its kind. Symbol
downloads are off until the user enables them, because a download tells the server
which binary is open. A PDB is used only when its GUID and age match.

## How we measure types

Compile programs with DWARF, remove the symbols, and compare the inferred types with the
real ones.
