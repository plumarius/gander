# gander

gander is a terminal tool for reading, debugging and emulating binaries. These are
the words its code, docs and messages use.

## The file

**Project**:
A set of **Images** that the user works on together, such as a program and its
libraries. The user makes it with `gander project new`, and it is a folder with their work. Without one, gander uses a **temporary project**, which has no edits of its own.
_Avoid_: workspace, session

**Version**:
The contents that a file of a **Project** had at one time. Each edit belongs to one, and `gander project update` takes the edits to the next one.

**Image**:
One loaded binary, in the same shape for every file format.
_Avoid_: binary object, module (a module is an **Image** in a running process)

**Mapping**:
A range of addresses and where its bytes come from. **Mappings** decide what is at
an address.
_Avoid_: segment (the ELF and Mach-O term)

**Section**:
A named range that the file describes. It is information for the reader and does
not decide what is at an address.

**Import**:
Something the **Image** takes from another library. It has a name, or only a number, which gander
writes as `#12`.
_Avoid_: external symbol, undefined symbol

**Source name**:
The name that the source has for a symbol or an **Import**, such as `Shape::area` for `_ZNK5Shape4areaEv`. It has no
parameters, so two functions can have the same one. A symbol of C has only one name.
_Avoid_: demangled name

**Virtual function**:
A function of a class of C++ that the program calls through the **Class table**. Without a symbol, its name is the class
and its place there, as in `Shape::virtual_2`.

**Class table**:
The addresses of the **Virtual functions** of a class, in the order that its base classes have. gander shows it as `vtable for Shape`,
and in a program built with MSVC as ``Shape::`vftable'``. A class with many bases has a table for each part of the object: in
``Square::`vftable'{for `Named'}``, `Named` is the base whose part uses the table.

**Entry**:
A record of a table that has a name and a function, such as `echo` in the commands of a server. gander finds these tables in the data.
_Avoid_: command, handler

**Forwarder**:
An export of a PE library that is in another library, such as `copy` in `other.copy_it`. It has no address in this one.
_Avoid_: redirect, alias

**Import link**:
The connection between an **Import** and the function or data in another **Image** of
the **Project**.

**Location**:
An **Image** and an address in it.

**Recording**:
What a program did in one run, in a file, for questions after it: which blocks ran, in which file, and how many times, and its system calls.
_Avoid_: trace (a trace has the order), coverage (what gander knows about the bytes of a file)

**Function hint**:
An address that the file says is the start of a function, with the place that says
so.

**Code extent**:
The start and the size of a piece of code that the file describes as one function.

**Convention**:
Where a function takes its arguments and leaves its results, and which registers it can change. Functions of C and C++
have the one of Linux, and the ones of Go have their own.
_Avoid_: ABI

**Part**:
Code of a function that the compiler moved away from the rest because it runs rarely, such as `parse.cold`. It belongs to
its function.
_Avoid_: chunk, tail, cold function

**Landing pad**:
Code inside a function where the program continues after an exception, such as a
`catch` block.

**Coverage**:
What gander knows about each byte of a file: decoded, recognized but not decoded,
padding, or unknown.

**Diagnostic**:
A problem in the input that gander reports and then continues.

## The analysis

**Fact**:
Something the **Discovery queue** or the user added, such as "0x401000 is a
function".
_Avoid_: property, attribute

**Claim**:
What one source says about something, with its **Origin**.

**Origin**:
Where a **Claim** comes from: the user, debug information, a type library,
an agent, inference, or an observed run.
_Avoid_: provenance, source

**Edit**:
A name, a comment or a **Mark** that the user or an agent gave to an address. An **Edit** can be undone, and it is
never deleted.
_Avoid_: annotation, note

**Correction**:
An **Edit** that says what the analysis cannot find or finds wrong, such as a function that never returns. The analysis starts
again with it.
_Avoid_: override, fixup, hint

**Route**:
The calls that connect a function with something that brings data from outside, such as `recv`. One function
reaches both.
_Avoid_: call path, trace

**Mark**:
What the user or an agent says about a function that they read: reviewed or suspicious, and why.
_Avoid_: tag, bookmark, status

**Discovery queue**:
The work that finds code and adds **Facts**. New code adds more work to it.

**Batch**:
A group of **Facts** published together. Planned, see ADR 0002.

**Request**:
A question the engine can answer from **Facts** and other **Requests**, such as
"the types in this function". Planned: its answer is remembered until a **Fact** that it used changes,
see ADR 0002.
_Avoid_: pass, query, job

**Use**:
A place that refers to a function or to data: an instruction that calls, jumps, reads,
writes or computes the address, or a pointer in the data.
_Avoid_: xref, cross-reference

**Call group**:
Functions that call each other in a cycle. Most groups hold one function. Planned: they are
solved together, see ADR 0002.
_Avoid_: SCC, component

**Signature**:
The types of a function's parameters and result, as its callers see them.

**Declaration**:
A type, or what a function takes and returns, that the user or an agent wrote in C.
_Avoid_: prototype for a type, annotation

**Disagreement**:
Two **Declarations** that give one value types that cannot both be true. The value has no type, and gander shows both.
_Avoid_: conflict, error

**Type library**:
Types and **Signatures** for one library, platform and version, such as libc on
macOS ARM64.

**Known library**:
A library whose functions gander knows by their bytes, to name them in a program that has them inside. The usual ones come with gander, and
the user teaches it others with `gander learn`.
_Avoid_: signature file, pattern, FLIRT

**Review mark**:
What the user or an agent thinks of a function while auditing: reviewed or suspicious,
with an optional note. A function without a mark is not reviewed.

## Running code

**Target**:
Something that runs and can be controlled: a process, a kernel, or an emulated
program.
_Avoid_: debuggee, inferior

**Stop point**:
What the user wants a program to stop at, as `--at` says it: a place, a write to memory, a bad use of the heap, or a
system call. All the processes of a run have the same ones, and one can wait until its file is in memory.
_Avoid_: breakpoint (an address where one process stops)

**Address space**:
The memory in which a live address has a meaning: one process, or the kernel.

## The screen

**Omnibox**:
The one input that finds places and runs **Actions**.
_Avoid_: command palette, search bar

**Action**:
Something the user or an agent can do. The **Omnibox**, the keys, the right click menu
and the command line all offer the same **Actions**.
_Avoid_: command

**Listing**:
The view of the code at its addresses.
