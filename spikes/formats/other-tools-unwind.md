# Unwind information and calling conventions: what other tools do

How to read this:
- `[S]` = I read it in source. `[D]` = I read it in the vendor's documentation. `[I]` = my inference; I did not run anything.
- `L/` = `lldb/` (not in the repo) (LLVM commit f5b602a). `LS/` = `L/source/Symbol/`. `RCU` = `L/source/Target/RegisterContextUnwind.cpp`.
- `G/` = `vendor/ghidra/Ghidra/`. `X86/` = `G/Processors/x86/data/languages/`. `ARM/` = `G/Processors/AARCH64/data/languages/`. `GS/` = files of the same commit that the partial checkout lacks, in `ghidra-src/` (not in the repo).
- `GB/` = `G/Features/Base/src/main/java/ghidra/app/util/`; the `pe` files are in `bin/format/pe/`.
- `B/` = `vendor/binaryninja-api/`. `BX` = `B/arch/x86/arch_x86.cpp`. `BA` = `B/arch/arm64/arch_arm64.cpp`.
- `A` = `vendor/angr/angr/calling_conventions.py`. `R/` = `vendor/rizin/`. `gander:` = `src/`, commit 3bcb9d9 (the worktree also has edits of a spike that are not committed, and I did not study them).
- `MS-EH64`, `MS-CC64`, `MS-EHARM`, `MS-ABIARM` = pages `exception-handling-x64`, `x64-calling-convention`, `arm64-exception-handling`, `arm64-windows-abi-conventions` on learn.microsoft.com/cpp/build. `APPLE` = "Writing ARM64 code for Apple platforms". Text copies are in `msdocs/` (not in the repo).

## Short answer

1. Keep gander's `CallFrame` as the common row. Every source can become one. Add a source name, what the source promises, an optional link to a parent, and an optional handler.
2. Do not add only a "valid" flag. LLDB has one, and I found no code that decides with it.
3. Make the return address a rule, and let the architecture say what a function looks like at its entry.
4. A convention is a few facts plus ONE function that places a whole signature. No caller may count registers by itself.
5. The platform picks the convention. A function with better evidence replaces it. A guess about the compiler never does.

## 1. The common unwind model

LLDB converts every source into an `UnwindPlan`: rows by code offset, and each row says how to get the frame address (CFA) and each register `[S]` (L/include/lldb/Symbol/UnwindPlan.h:42-51). gander's `CallFrame` is the same idea (gander:loaders/elf/callFrames.ts).

LLDB can say these things and gander cannot:
- Aligned frame address, for functions that realign the stack (UnwindPlan.h:35-40, 59-73).
- "The return address is in this register" (UnwindPlan.h:546-551).
- A constant value, and a frame address found by a search on the stack (UnwindPlan.h:212-219).
- Where the plan is valid, who made it, and if it is true at all instructions (UnwindPlan.h:476-516).

### What each source describes

| Source | Prologue | Body | Epilogue | Evidence |
|---|---|---|---|---|
| `.eh_frame` | rows | rows | often, but not promised | `[S]` LS/DWARFCallFrameInfo.cpp:200-207 |
| compact unwind | nothing | one row | nothing | `[S]` LS/CompactUnwindInfo.cpp:734-965, 740 |
| `.xdata` x64 | rows, by offset | last row | not in the rows | `[D]` MS-EH64 case a: the unwinder reads the INSTRUCTIONS from the pc and simulates them |
| `.xdata` ARM64 | one code per instruction | full codes | described, as "epilog scopes" | `[D]` MS-EHARM |
| no `.pdata` entry, x64 | - | leaf function: `[rsp]` is the return address | - | `[D]` MS-EH64 |

Two results matter for gander:
- On Windows x64, "no entry" is an ANSWER (a leaf function), not "unknown". gander returns null for both, and a stack stops there (gander:engine/crash/core/coreStacks.ts:37 turns null into "unknown").
- Compact unwind is only true in the body. At the first instruction of a function it is wrong, and it does not tell you so.

Example. For `push rbp; mov rbp, rsp; ...; pop rbp; ret`, compact unwind says "frame address = rbp + 16" for the whole function. At `push rbp` and at `ret` the true answer is "rsp + 8".

### How LLDB picks a source

- For a caller frame (the pc is after a call): object file (PE) -> symbol file -> .debug_frame -> .eh_frame -> compact -> ARM exidx `[S]` (LS/FuncUnwinders.cpp:56-78).
- For the frame that is running: symbol file -> .debug_frame, .eh_frame and PE, each "augmented" by reading instructions -> instructions only `[S]` (FuncUnwinders.cpp:379-433).
- The order is written in code. In the files I downloaded, `GetUnwindPlanValidAtAllInstructions` has no caller; only `Dump` prints the member `[S]` (UnwindPlan.cpp:528). A comment says there is "no way" to ask eh_frame if it is asynchronous (RCU:997-1000).
- "Augment" means: check that the prologue is described, find each epilogue in the instructions, and add rows `[S]` (L/source/Plugins/UnwindAssembly/x86/UnwindAssembly-x86.cpp:67-168; x86AssemblyInspectionEngine.cpp:1322-1551).
- When a compact entry says "use DWARF", LLDB returns nothing, so .eh_frame must answer (LS/CompactUnwindInfo.cpp:956). So one file mixes two sources, function by function.

### What the others do

- Ghidra does not build rows. It turns CFA opcodes into comments (GS/DwarfCallFrameOpcodeParser.java) and only marks `.xdata` as data (GB/bin/format/pe/PEx64UnwindInfo.java) `[S]`. Its stack depth comes from its own analysis.
- Binary Ninja and rizin use `.pdata` only to find functions and try blocks `[S]` (B/view/pe/peview.cpp:1912-1954; R/librz/bin/p/bin_pe64.c:517-633). The Binary Ninja core is closed, so more can exist there.

## 2. Parts, handlers and the return address

### Links between parts

| Format | What it says |
|---|---|
| `.xdata` x64 | `UNW_FLAG_CHAININFO` + the parent's RUNTIME_FUNCTION `[D]` |
| `.pdata` ARM64 | a link record, only for jump islands `[D]`. Moved parts have a full record of their own; `end_c` marks a "phantom" prologue `[D]`. No parent address `[I]` |
| `.eh_frame` | nothing. Each part has its own FDE `[I]` |
| compact | `UNWIND_IS_NOT_FUNCTION_START`, with no parent. LLDB defines it and I saw no use (CompactUnwindInfo.cpp:36) `[S]` |

All tools follow or skip the x64 link, and then lose it `[S]`:
- LLDB joins the parent's codes and drops the address (L/source/Plugins/ObjectFile/PECOFF/PECallFrameInfo.cpp:98-117, 192). It has no guard against a cycle there.
- Ghidra follows it with a cycle guard (PEx64UnwindInfo.java:169, 208-223) and only uses it to NOT create a function (GB/bin/format/pe/ImageRuntimeFunctionEntries_X86.java:142-145).
- Binary Ninja does `continue` on chained entries (peview.cpp:1934-1938). Rizin follows the chain for the handler only.

A chain does not always mean "moved away". MS-EH64 gives two uses: code in another place, and saves of registers that happen late in the SAME run of code `[D]`. So the parent link means "same function", and nothing about distance.

gander guesses the link today: a start whose rule is not "rsp + 8" is a part (gander:engine/discovery/parts.ts:113-123). That guess stays useful for ELF. On PE, the file's own link must win.

### Handlers

- LLDB reads the personality and the LSDA of compact unwind and .eh_frame, and never uses them in the files I have. For PE it does not read the handler `[S]`.
- Rizin assumes that every handler has the C `__try` table, then drops values that are out of range (bin_pe64.c:594-630) `[S]`. The bytes of a C++ function have another format, so the result can be false `[I]`.
- Ghidra finds C++ tables by a search for magic numbers in `.rdata`, not from the handler (GS/PEExceptionAnalyzer.java:84-109) `[S]`.
- gander skips the personality and assumes one LSDA format (gander:loaders/elf/unwindRecord.ts:74) `[S]`.

Lesson: the format of the data depends on WHICH function handles it. Keep the pair {function, data}. Convert to gander's `GuardedCode` only for handlers that we know by name (`__gxx_personality_v0`, `__C_specific_handler`, `__CxxFrameHandler3`).

### Return address in a register

- LLDB: an ARM64 entry row is "CFA = sp + 0, pc is in the return address register" (L/source/Plugins/ABI/AArch64/ABIAArch64.cpp:202-219) `[S]`. x86-64 is "CFA = rsp + 8, pc is at CFA - 8" (ABISysV_x86_64.cpp:854-898) `[S]`.
- "Not saved" is only possible for the running frame, or one that a signal stopped. LLDB checks this (RCU:1491-1571) `[S]`. Without the check, an unwinder can repeat the same frame for ever `[I]`.
- gander has `RETURN_ADDRESS = 8` in three jobs: the entry rule, the test for a part, and stack offsets (gander:engine/inference/stackRule.ts:8,15; parts.ts:118). It also only maps rbp and rsp as frame registers. x64 `.xdata` can name any register, such as r13 or rbx.
- An unwinder also needs the convention: a register with no rule is lost if calls can change it, and the same if they cannot (RCU:1586-1624) `[S]`.

## 3. How a convention is described

| Tool | Form | Shared slots | Shadow space | Result |
|---|---|---|---|---|
| rizin | flat list `arg0..argN` | cannot say it | cannot say it | one register |
| Ghidra | XML table + about 12 rule classes | `<group>` of XMMn and GPRn (X86/x86-64-win.cspec:47-78) | stack starts at 40 = 8 + 32 (79-81) | storage pieces |
| angr | class facts + `next_arg` code | `SHARED_ARG_SLOTS` (A:762-764) | `STACKARG_SP_BUFF` | tree of places |
| Binary Ninja | facts + functions that can be replaced | one boolean (B/binaryninjaapi.h:19258) | one boolean (19271) | list of components |
| LLDB | only code, for each ABI | wrong, see below | wrong, see below | code |

All rows `[S]`. The best evidence for "facts + code" is Binary Ninja:
- Windows x64 is about 70 lines of facts (BX:5715-5786).
- System V needs real code: it classifies each 8 bytes, and gives the registers back if the struct does not fit (BX:5131-5332, 5621-5692).
- Go's stack convention needs its own `GetCallLayout`, because results come after arguments (BX:5824-5926).
- Apple ARM64 is ARM64 plus two booleans: variadic arguments go to the stack, and stack arguments have natural alignment (BA:2580-2598).

A table alone does not end up smaller. Ghidra's "data" grew these rules in code: MultiSlotAssign, MultiSlotDualAssign, MultiMemberAssign, ConvertToPointer, ConsumeExtra, ConsumeRemaining, ExtraStack, HomogeneousAggregate, GotoStack, PositionMatchFilter, VarargsFilter, ShareStackAction `[S]` (GS/). Its Apple table still uses `align="8"` for stack arguments (ARM/AARCH64_apple.cspec:122) `[S]`, but `APPLE` puts two `char` at `sp` and `sp+1` `[D]`.

How each hard case fits:
- **Shared slots**: `f(int, double, int)`. Slot 0 -> ecx, slot 1 -> xmm1, slot 2 -> r8d. One counter, not two.
- **Shadow space**: stack arguments start 32 bytes higher. It is one number.
- **Hidden return pointer**: Windows and System V use the first integer register, so every argument moves by one. ARM64 uses x8, so nothing moves. On Windows, after `this` or before it is also a choice (x86-64-win.cspec:135-136) `[S]`.
- **Varargs**: Windows x64 puts a float in BOTH registers `[D]` MS-CC64. System V puts the number of vector registers in al. Windows ARM64 uses no vector registers at all `[D]` MS-ABIARM. Apple uses 8-byte stack slots `[D]`. So layout must know where the variadic part starts.
- **Split structs**: one argument needs a LIST of pieces (`{double; long}` -> xmm0 + rdi). Binary Ninja's model is right: components with place, offset and size, plus an `indirect` flag (B/binaryninjacore.h:2782-2848) `[S]`.
- **Windows structs**: 1, 2, 4 or 8 bytes go in a register, and all other sizes go by pointer `[D]`. 3 bytes is a pointer.
- **HFA**: a struct of up to 4 equal floats uses one vector register for each `[D]`. Partly full: it goes to the stack, and the remaining vector registers are then closed (ARM/AARCH64_apple.cspec:125-133) `[S]`.
- **C++ types**: on Windows, a constructor or a base class changes how a value returns, also for 8 bytes `[D]`. Size alone is not enough. The signature must say "not trivial".

## 4. Who picks the convention

- LLDB: one ABI per process, from architecture and OS (ABIWindows_x86_64.cpp:114-122) `[S]`. A mixed function cannot be right.
- Ghidra: format + machine + a guess of the COMPILER (X86/x86.opinion; GB/opinion/PeLoader.java:878-1092) `[S]`. A PE that looks like GCC gets the `gcc` table, and its default is System V. So a MinGW x64 program starts with the wrong registers `[I]`.
- Binary Ninja: the platform, and then the function can replace it, with a confidence `[S]` (B/function.cpp:894). UEFI comes from the PE subsystem, 10 to 13 (B/platform/efi/platform_efi.cpp:135-164) `[S]`. This is the model to copy.
- angr: tables for architecture and OS, a separate table for language, used only when it is certain, and then a match with the registers that the function reads (A:3580-3717, 3829-3839, 1414-1468) `[S]`.

Mixed cases that I found `[S]`:
- `ms_abi` in ELF and System V in PE: Ghidra and Binary Ninja have both conventions on x86-64 and let a user pick one for each function. I found no reader of `DW_AT_calling_convention` that picks it. GCC writes no such mark for `ms_abi` as far as I know `[I]`.
- Go: the same registers on every OS (A:3664, 3694). There are two Go conventions in one program, and small helpers with their own rules, such as `duffzero` (X86/x86-64-golang.cspec).
- Rust on Windows: `rustc` returns up to 16 bytes in rax:rdx for its own functions, which Windows never does (A:1830-1876).
- Swift: self in x20, error in x21, async in x22, in 8 mixes (BA:2702-2807). Objective-C has helpers with other registers (BA:2601-2618).

## 5. What they got wrong, and what to copy

Mistakes to avoid `[S]` unless marked:
- LLDB Windows x64 arguments: the stack starts at sp + 8 with no shadow space (ABIWindows_x86_64.cpp:251), and a float does not use a slot (283-291). The code is a copy of System V with other registers.
- angr puts 3-byte structs in a register on Windows (A:1780-1781).
- LLDB drops all epilogue rows for a function in several pieces: "Only continuous functions are supported" (FuncUnwinders.cpp:90 and five more).
- LLDB does not add epilogue rows if the frame register is not sp or fp (x86AssemblyInspectionEngine.cpp:1533-1539). On Windows this is common `[I]`.
- LLDB counts saved d8-d15 in compact unwind but does not report them (CompactUnwindInfo.cpp:1400-1415).
- LLDB needs a special case for clang's OUTLINED_FUNCTION, whose rules are wrong (RCU:896-916). Old clang from Xcode 6 wrote wrong STACK_IND entries, so LLDB refuses that mode (CompactUnwindInfo.cpp:789-794). gander knows a similar case in old glibc (gander:engine/inference/follower.ts). Rules need a check, not only trust.
- `pc - 1` for a caller frame is spread over several places in LLDB (RCU:586-618, 119-143).

Copy: one row model; `pc - 1` in one place; Binary Ninja's facts, components and platform choice; Ghidra's "stop at the first argument that cannot be placed" (GS/ParamListStandard.java:192-209), which gander already does with `break`.

gander today has the two-counter problem in two places: `inOrder` in gander:engine/inference/convention.ts, and again in gander:engine/emulation/call.ts:37-56. Other users read the flat `arguments` list. Windows x64 breaks all of them.

## 6. Proposed interfaces

```ts
// loaders: what the file says. Every reader (eh_frame, compact, xdata) returns this.
interface UnwindEntry {
  start: Address; size: bigint;
  source: "ehFrame" | "debugFrame" | "compact" | "xdata";
  /** Where the rules are promised. The body always is. */
  covers: { prologue: boolean; epilogue: boolean };
  /** The start of the entry that this one continues. null: the file does not say. */
  partOf: Address | null;
  handler: { function: Address | null; data: Address } | null;
}
interface UnwindInfo {
  entryAt(at: Address): UnwindEntry | null;
  /** "leaf": the file promises that this code has no frame. "none": nothing says it. */
  frameAt(at: Address): CallFrame | "leaf" | "none" | "unreadable";
}
// CallFrame stays, with two changes: registers have gander's names and not DWARF numbers,
// and `returnAddress` is a RegisterRule: { stored: -8 } on x86-64, { register: lr } on ARM64.

// architecture
interface EntryState { frameAddress: { register: Register; offset: bigint }; returnAddress: RegisterRule } // rsp + 8, or sp + 0

// conventions
type Place = { register: Register } | { vector: number } | { stack: number }; // from the stack pointer before the call
interface Piece { place: Place; offset: number; size: number }
/** `indirect`: the pieces hold a pointer to the value. `copies`: other places with the same value (Windows varargs). */
interface PlacedValue { pieces: Piece[]; indirect: boolean; copies: Piece[]; name: string | null; type: Typed | null }
interface CallLayout {
  arguments: PlacedValue[]; result: PlacedValue | null;
  stackSize: number;          // with the shadow space
  isComplete: boolean;        // false: the arguments after the last one have no known place
}
interface Convention {
  name: "sysv" | "win64" | "aapcs64" | "appleArm64" | "winArm64" | "goRegisters" | "goStack";
  /** For code with no signature: the places that can have an argument, by slot. */
  slots: { general: Register[]; vector: number[]; areShared: boolean };
  reservedStack: number;      // 32 on win64
  changedByCalls: { general: Register[]; vector: number[] };
  /** `variadicFrom`: the index of the first variadic argument. null: it has none. */
  layout(signature: Signature, variadicFrom: number | null): CallLayout;
}
/** Order: the user -> the file for this function (debug information, Go tables) -> the platform. */
function conventionOf(image: Image, start: Address | null): Convention;
```

Rules that go with them:
- One file has one ordered list of sources. "Use DWARF" in a compact entry goes to .eh_frame for that function.
- If the pc is outside of what `covers` promises, read the instructions (as Windows itself does), or say that the stack is not certain. gander already follows instructions in `follower.ts`, so the epilogue reader can start there.
- `layout` is the only code that counts registers. Inference, emulation and `run` all read its pieces.
- Write one shared `layout` that reads facts, for win64, aapcs64, appleArm64 and winArm64. Write separate code for sysv and Go.
- Do first, on ELF only and with no change of output: `layout` + pieces, then `returnAddress` as a rule, then `UnwindInfo`. `partOf` and `"leaf"` arrive with PE.

### What the unwind interface cannot express
- Functions that realign the stack, when the rule is not a DWARF expression (LLDB's AFA).
- A partial save: ARM64 keeps only the low 64 bits of v8-v15.
- A return address signed by pointer authentication. It needs a mask or a flag on the rule.
- Rules that are false (outlined functions, old glibc). It can only say what the file promised.
- A part shared by several functions: `partOf` has one parent.
- x86-32 PDB rules that search the stack, and Swift async frames, which are not on the stack.

### What the convention interface cannot express
- Local functions whose registers the compiler changed (interprocedural optimization). Only the code shows it.
- x87 results (`long double`), `__m256`, SVE and `__vectorcall`: `vector: number` has no width and no other kind of register.
- C++ types that are not trivial, until `Signature` says it.
- Swift self, error and async, and Go's closure register. They need an `extra` list later.
- Rust on Windows, unless it gets a convention of its own.
- Helpers with their own list of changed registers (`__chkstk`, `duffzero`). They need a table by function name, not a convention.
- A call to a function with unknown variadic arguments: `variadicFrom` is then a guess.

## What I did not check
- I read code and documents only. I ran no tool on a PE or Mach-O file, so every "effect" above marked `[I]` needs a test.
- Counts of real files (how often chains, r13 frames or compact-only functions appear) are not measured.
- The LLDB claims about "no use" cover only the files that I downloaded.
