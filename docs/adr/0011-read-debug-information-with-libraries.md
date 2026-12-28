---
status: accepted
---

# Read DWARF and PDB with `gimli` and `ms-pdb`, as WebAssembly

gander reads DWARF with `gimli` and PDB with Microsoft's `ms-pdb`. A small Rust module of our own calls
them, runs as WebAssembly, and returns records in batches.

In `spikes/debug-information`, both returned the same records as LLVM, and records with an unknown kind
arrived as raw bytes. That is what [ADR 0005](0005-explain-every-byte.md) asks for.

## Considered options

- **Our own readers in TypeScript**: full control, but a lot of work that these libraries already do well.
- **The libraries as native code**: up to 1.5 times faster, but it needs a build for each system, and a
  bug can crash gander. The input is untrusted.

## Consequences

- Our module checks that each iterator reached the end, because `ms-pdb` stops without an error on a
  damaged record. The bytes that remain are reported as unknown.
- We keep our own list of names for kinds that the libraries do not know.
- Sections that `gimli` does not read, such as `__apple_names`, are our work.
- The module has a limit of time and memory. A failure in it is a result, and gander continues.
- WebAssembly has at most 4 GB, so the module keeps little of each entry. It leaves out the parameters of functions that a class only announces, which are up to
  40% of the entries of a large program. `libmozjs-128`, with 460 MB of DWARF, takes 1.4 GB and 6 seconds.
- When no entry can point to another unit, the module forgets the entries of each unit at its end. The abbreviations say it, because they have the form of
  every link. V8 (`libnode115`), with 2.4 GB of DWARF, takes 3 GB and 45 seconds, and it did not fit before. A file that `dwz` made smaller has such links, so
  all its entries stay until the end.
- Equal types are one type in the result. V8 has 21 million, and 0.8 million are different. Two are equal only when their name, place, size, members, and the
  types that they use are equal. A hash finds the candidates, and then a full comparison decides, so a mistake can leave a copy but cannot join two types.
- gander saves the tables of the module, because each command would need the 45 seconds again: [ADR 0012](0012-the-analysis-is-a-flat-file.md).
- Of a PDB, gander only reads the names that the linker writes, which is all that a public PDB has. It also gives the kind of each one, and the names of Microsoft
  say the types of the parameters. The GUID has to be the one of the program, and so does the age, which is in the header of the stream of the linker (DBI): the one
  in the stream with the GUID can be another. In 58 files of Windows, the 551,621 names and their addresses are those of `llvm-pdbutil`.
- gander looks for a PDB only next to the program, as it does for a `.dwp`. It downloads nothing, because a server would then know which program is open.
- More memory for the module is not an option now: Bun 1.4.5 gives at most 4 GB, also to a module of 64 bits.
