# The image model

Every loader fills in the same model, and the engine reads only that model. Details
of one format stay available in a separate, typed place.

```ts
interface Mapping {
  address: Address;
  size: bigint;
  source: { id: SourceId; offset: FileOffset; size: bigint } | null; // null: zeros
  permissions: { read: boolean; write: boolean; execute: boolean };
}

type FormatDetails =
  | { format: "elf"; elf: ElfDetails }
  | { format: "pe"; pe: PeDetails }
  | { format: "macho"; macho: MachoDetails }
  | { format: "raw" };
```

Only ELF and PE are done. An image has its platform (the processor, the system and the calling convention are three
separate facts, see [ADR 0023](../adr/0023-formats-systems-and-processors.md)), mappings, sections, symbols, imports, exports,
relocations, function hints, coverage and diagnostics.

- **Mappings decide, sections describe.** An ELF file without section headers still
  opens.
- **An import is not a symbol at address 0.** It has its own type, with a name or an
  ordinal, a library, and the slot that the loader fills.
- **A function hint keeps its origin**, such as `.pdata` or a symbol.
- **A function is like the ones of C, or `conventions` says what it is.** The table that every program of Go has names its
  functions, and says which ones are assembly.
- **One file can hold several images.** A fat Mach-O offers one candidate for each
  architecture, and the user can choose.
- **The rules of the stack can be about one address.** The ones of PE are not true in an epilogue, so gander reads the
  instructions there, as Windows does. A rule also says when the code is a part of a function that is far away.
- **A broken file gives partial results.**

Ideas come from Rizin's maps, the traits in Rust's `object`, CLE's function hints and
Ghidra's load specifications.
