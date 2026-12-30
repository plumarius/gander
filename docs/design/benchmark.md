# Does gander help an agent?

We measure it: the same agent solves the same exercises with gander, and with the usual tools (Ghidra, gdb, objdump, strace, radare2,
angr). A script checks each answer. How to run it is in [tools/benchmark](../../tools/benchmark/README.md).

## What we know so far

- **Claude Opus 5.6 solves almost everything with both groups of tools.** In three rounds, 73 of 80 with gander and 53 of 55 with the usual tools. All 9 failures are in one
  exercise, `versions`: the one changed function between two builds with other compiler options. There gander has 1 of 8, and the usual tools 2 of 4.
- **gander is not faster in general.** In the five new exercises of round 3 it was slower in four, and about the same in one.
- **The fixes work where they were for.** `engine` went from 262 s and 233 commands to 108 s and 31 commands.
- **A right answer in a long list is not enough.** In round 3, `gander changes` showed the right pair of `versions` in row 28 of 558, and no agent understood it.
- **A cheaper model separates the exercises better.** Claude Haiku 5.5 solved 3 of 5 in both groups. That is one trial of each, so it says nothing about which tools are better.

### Round 4: a cheaper model

2026-12-29, gander `797c45b`, Claude Haiku 5.5, the five exercises that were new in round 3, one trial of each in each group. No trial was stopped by a safety check.

| Exercise | gander: solved | gander: seconds | usual: solved | usual: seconds |
|---|---|---|---|---|
| `rabbithole` | yes | **70** | yes | 116 |
| `dialtone` | yes | 87 | yes | **76** |
| `update-windows` | yes | **202** | yes | 319 |
| `ledger-windows` | no | 275 | no | 118 |
| `sprint` | no | 975 | no | 2426 |

Later, one more trial of `sprint` with gander `378f78c`, which has a faster `--if`: not solved, in 1029 s. The agent did not use `--if`, so it says nothing about that change.

- **No failed trial gave a wrong answer.** All five said that they did not solve it.
- **`sprint` is hard when the model does not remember it.** Opus solved it in about 60 s, and its 8 agents knew the exercise. None of the three of Haiku said that it knew it. Each one wrote a
  copy of the machine in Python that did the same as the program where they compared them, and did not find out what the input means. The one with the usual tools used all the 40 minutes.
- **`ledger-windows`:** both agents read the old format, at least in part, and stopped soon in the functions of the new one, after 5 and 2 minutes of the 40 that the task gives. Opus solved it in 8 of 8 trials.
- **The agents of gander used more commands** in the five exercises: 20 against 8 in `rabbithole`, and 32 against 11 in `update-windows`.

#### Why not to trust round 4 too much

- **It is one trial of each exercise.** A difference in seconds, or one more solved, can be luck.
- We used `dialtone` and `update-windows` to improve gander after round 3, so they are not new for it.
- The analysis of Ghidra was ready before its trials, as in the other rounds. gander analyzed during the trial.

### Round 3: the new version, and five new exercises

2026-12-27, Claude Opus 5.6, 4 trials of each exercise in each group, 64 in total. No trial was stopped by a safety check. The seconds are the middle, and then the
shortest and the longest.

First, the exercises of round 2 again, only with gander (`71fcd33`):

| Exercise | solved | seconds | gander in round 2 | usual tools in round 2 |
|---|---|---|---|---|
| `ledger` | 4 of 4 | 128 (112 to 150) | 145 | 317 |
| `firmware-page` | 4 of 4 | 61 (56 to 62) | 58 | 70 |
| `firmware-wifi` | 4 of 4 | 58 (50 to 71) | 76 | 52 |
| `database` | 4 of 4 | 65 (62 to 84) | 91 | 66 |
| `engine` | 4 of 4 | 108 (75 to 109) | 262 | 190 |
| `versions` | **0 of 4** | 2484 (2303 to 2814) | 2122, 1 of 4 | 2150, 2 of 4 |

These six were used to improve gander, so they say that a fix works, and not that gander is better in general. The next five are new for both groups:

| Exercise | gander: solved | gander: seconds | usual: solved | usual: seconds |
|---|---|---|---|---|
| `rabbithole`: a password in a tree of checks (CSAW) | 4 of 4 | 32 (26 to 33) | 4 of 4 | **28** (24 to 30) |
| `dialtone`: a code of telephone tones (Google CTF) | 4 of 4 | 51 (45 to 57) | 4 of 4 | **31** (27 to 35) |
| `sprint`: a machine made of `printf` formats (Google CTF) | 4 of 4 | 60 (46 to 63) | 4 of 4 | **53** (51 to 58) |
| `ledger-windows`: `ledger` with programs for Windows | 4 of 4 | 139 (130 to 168) | 4 of 4 | 150 (126 to 218) |
| `update-windows`: the one changed function between two versions of a DLL | 4 of 4 | 77 (65 to 90) | 4 of 4 | **56** (46 to 64) |

- **`versions`:** all four agents had the right pair, `0x418c00` and `0x423a20`, in the output of a command. `changes` says "New check: test edx, edx (je), cmp dl, byte ptr
  [rbx + rdi] (jne)" and "It is probably this function". But there are 558 rows, and most of them only show another compiler option. So the agents went through the rows with scripts, and
  spent most of their 40 minutes on random tests of the language. None gave a wrong answer: all said that they did not know.
- **`dialtone`:** `run --libraries` with a folder that has libpulse and not libc did not find libpulse, in 4 of 4 trials. `gander libraries` says that it is found. The agents lost time there.
- **`update-windows`:** SQLite 3.46.0 and 3.46.1. In 80 to 95 of about 110 rows, the only change is the text of the version. The answer was about row 100, and `changes` called it
  `sub_1800d3950`, although gander knows that a table of the program names it `instr`.
- **Programs for Windows do not run in either group.** Agents of both groups wrote a small loader in C that puts the `.exe` in the memory of a Linux program, and called its functions.

#### Why not to trust round 3 too much

- The usual tools did not repeat the exercises of round 2. Their times there are from another day, and mostly with the lid of the computer closed.
- There are two versions of gander: `5630c19` for the Windows exercises, because only that branch reads PE files, and `71fcd33` for the others.
- All 8 agents of `sprint` knew the exercise, and three also remembered the flag, or most of it. In `dialtone` one remembered the answer. All of them say that their answer comes from the program.
- `update-windows` is easier than `versions`: both DLLs have the same compiler and options, so their functions are in the same order.
- The analysis of Ghidra was ready before its trials, as in the other rounds. gander analyzed during the trial.
- `decompile f` did not work for the usual group: it took the name `f` for an address, and stopped the list there. We saw it in `t104`, and it is fixed now.
- `t105` first read the file with Python, which is against the rules. It said it, and did it again with `gander bytes`. `t131` wrote a file outside of its folder, and said it.

### Round 2: harder exercises

2026-12-26, gander `220e11d`, Claude Opus 5.6, 6 exercises, 4 trials of each in both groups. The seconds are the middle, and then the shortest and the longest:

| Exercise | gander: solved | gander: seconds | usual: solved | usual: seconds |
|---|---|---|---|---|
| `ledger`: write a converter between two file formats, from two C++ programs | 4 of 4 | **145** (116 to 193) | 4 of 4 | 317 (142 to 596) |
| `firmware-page`: a write outside of a buffer, between two libraries of a router | 4 of 4 | **58** (53 to 97) | 4 of 4 | 70 (54 to 80) |
| `firmware-wifi`: two libraries of a router that read one file in different ways | 4 of 4 | 76 (55 to 96) | 4 of 4 | **52** (44 to 162) |
| `database`: from a core dump to the mistake in a changed SQLite | 4 of 4 | 91 (59 to 142) | 4 of 4 | **66** (62 to 69) |
| `engine`: from a crash to the mistake in a changed JavaScript engine | 4 of 4 | 262 (87 to 375) | 4 of 4 | **190** (81 to 231) |
| `versions`: the one changed function of Janet, between two builds with other compiler options | 1 of 4 | 2122 (1665 to 2592) | **2 of 4** | 2150 (126 to 3241) |

- **Four trials are few.** The largest difference is in `ledger`, and there the ranges overlap too. 1 of 4 against 2 of 4 can be luck.
- **`ledger`:** Ghidra gave up on `main` of both programs, and gander did not.
- **`engine`:** the agents wanted all the code that uses `[state+0x150]`. gander cannot search for it, so some printed function after function: 233 commands
  in the middle, against 18.
- **`database`:** gander shows the stack of a core and not its memory, where the SQL is. The agents read it with Python.
- **`versions`:** all 8 agents asked for the same: pair the functions of two programs. With gander they wrote that themselves, with about 3,000 commands each.
  The 5 that failed gave no wrong answer: all said that they did not know.

After the trials we tried a newer gander, `e5fcbf6`, which has `gander changes old new`. It pairs the right two functions, `0x418c00` and `0x423a20`, in 9 seconds. But it is one
of 300 changed pairs, in order of address, with 1,266 more functions without a pair. So the answer is there, and the agent still has to find it.
In round 3 the answer was in row 28 of 558, because functions with a new check are first, and 750 functions had no pair.

#### Why not to trust round 2 too much

- **The lid of the computer was closed** during most of the trials of the usual group (00:57 to 09:38). The computer was in a sleep mode, so those times may be too long.
- Tests of other work ran next to `t029`, `t030`, `t031`, `t032`, `t035`, `t041`, `t055` and `t067`, for a few minutes at most in each one.
- `TASK.md` did not tell the usual group that `decompile <file> all` shows every function. Several asked for it. Now it says it.
- The agents of `database` and `engine` knew the public source of the original, and some of `versions` too (`remembered: source`). `ledger` and the router are ours, so nobody knew them.
- `database` is too easy: the SQL that breaks the program is in the core as text.
- `t032` printed parts of logs of round 1, about another exercise, and said it. `t036` read 200 bytes of a report about `engine`. Neither was an answer to
  their exercise. Now the files of finished trials are hidden.

### Round 1: small exercises

Round 1, 2026-12-25, gander `614b494`, Claude Opus 5.6, 12 exercises, one trial of each:

| | gander | usual tools |
|---|---|---|
| solved | 12 of 12 | 11 of 11, and one stopped by a safety check of the model |
| time in the middle | 76 s | 54 s |
| text that the tools gave, in the middle | 81,000 letters | 43,000 letters |
| tokens written, in the middle | 4,400 | 4,000 |

The last three rows leave out `weather`, the one that was stopped, in both groups.

- **On small programs, the usual tools are faster.** They won 8 of the 11 pairs. C from Ghidra is shorter than assembly, and the guide
  of gander is 25,000 letters, which each agent reads first.
- **gander won where the question is about memory or about who uses something:** `flecks` (73 s against 130 s) and `script`, a heap overflow in a
  changed Lua (109 s against 593 s). There gdb was slow and had no names, and gander knew the functions of Lua.
- **gander found `main` in all the programs without symbols.** Ghidra without a person did not, in two of them (`not-obfuscated` and `relay`).
- **The exercises are too easy to tell the tools apart by answers.** Nothing was wrong in either group.

These are single trials, so a difference of a few seconds means nothing.

#### Why not to trust round 1 too much

- The analysis of Ghidra was ready before its trials started. It takes 15 s to 3 minutes. gander analyzed during the trial.
- The Linux of the usual tools is an emulated computer, so gdb is slow. On a real one, `script` would be faster.
- In round 1, Ghidra ran without a person and did not make functions for code that is only used through a pointer. For the next rounds our script does.
- We changed the usual tools during the round, to fix mistakes of ours. Two trials (`t008`, `t010`) had a broken `decompile`. `t008` was repeated as `t025`.
  `t010` was also stopped by a safety check, so it was not repeated.
- The model remembers public contests. In `weather` it said that it knew the flag. In five more trials it knew the exercise and not the flag.
- Both groups had one more source of help: general knowledge, such as the source of Lua.

## What to improve in gander

From the notes of the agents, checked by us. The first ones cost most.

Fixed after round 1:

- **Go programs crashed at random in `run`**: 57 of 200 runs, and now 0 of 200. It was a bug of QEMU on ARM64: it gave the program addresses of 48 bits, and
  x86-64 has 47. On a real Linux, 0 of 40 crashed.
- **`bytes` started before the address**: it gave whole rows, and one agent joined them and got a wrong answer first. Now it gives exactly the bytes that you ask for.
- **`run --read` did not take names or addresses of the file.** Now it does, as `--at`.
- **`--if` did not compare two registers.** It has a new syntax: `rdx>rcx`, `u32[rsp+8]!=0`, `text[rdi]=="hello"`. Before we wrote it, three agents
  got 12 conditions to write, each one with another syntax: `[rsp+8:4]`, `u32(rsp+8)` or `u32[rsp+8]`. All three wrote the 12 as we expected, so
  that did not decide it. We chose brackets with a type because `u32(rdi)` looks like a conversion.
- **The guide was 21% of what an agent read.** It had 25,000 letters, and now it has 7,600 and one page for each topic. Words such as `dword ptr`, which some
  agents cut out, were only 2%, so they stay.
- **`run` did not stop at the first write outside of a heap block**, and `script` needs it. Now `--at bad-write` does, and one command gives the answer of `script`.
  Of 400 bad writes at places that we know, it found 400, and it stopped at no good one, with 15 kinds of glibc and musl, and in
  programs of Debian such as Python with threads, Perl, sort and git.
- **`emulate` showed a text as numbers** in a program without debug information. Now the size comes from the symbol: `flag = "01011100010001110000"`, and before it was three
  numbers, the first one `0x3030313131303130`.
- **`code` showed bytes that never run** when the loader writes code, and `bytes` showed the new ones without saying it. Now both show what the program has when it
  starts, and say which relocation wrote it. `relocations` lists them. In `eldar`, `0xa290c2` was `add byte ptr [rax - 0x80], al`, and now it is `mov rdi, 0x404040`.
- **The cases of a `switch` were not at their targets.** Now they are, with the values of the source, also when the first one is not 0: `case 3, 5..7` and `default`.
  In 2,663 tables of sqlite, lua, zlib and redis, with gcc and clang, we found no wrong value. In our example, Ghidra has the same values at the same places.
- **`main` of Go was not found**, and only some commands said which names are near. Now all of them do, also `run --at`, with `main.main` first.
- **`run` kept only the end of a long output, and did not say it.** Now `notes` says how many bytes there were, and `--output` saves all of them. The lines that QEMU wrote there are gone.
- **A place with an index had no note.** Now `[rax*8 + 0x5100]` is `table[...]`, and `[rcx + rax*8]` too when `rcx` has the address. A program without symbols gets the
  address, as in `0x5100[...]`. In sqlite, lua, zlib and redis, 4,263 names are those of the relocations and 2 are not. The names do not say which element it is.

Fixed after round 2:

- **A handler in a table had the name of the next row.** gander did not take `"/"` for a name, and the table after it filled the hole. Now the code that uses a table says where it starts,
  and gander compares each table with the same one moved by one row. In 661 programs with symbols, 43 of 18,630 names are wrong, and before 1,798 of 16,894 were.
  In 263 more programs, which we did not use to choose the rule, 13 of 12,234, and before 308 of 11,743.
- **No search for the code that uses an offset.** `offset program 0x150 write` finds it, also when an instruction writes 16 bytes and the offset is in the middle.
  This found one more mistake: `movups [rdi], xmm0` and most of AVX looked like reads. Now LLVM and gander agree on the 3,478 kinds of instructions of five programs.
- **No way to read the memory of a core.** `strings`, `bytes` and `uses` take a core dump, and `heap` says where its heap is broken. In `database` it is one command: the block at `0x642f80`.
  In 20 core dumps with glibc 2.31, 2.39, 2.42 and 2.44, `heap` has the 7,040 blocks that the programs printed. Between two broken blocks it leaves some out, which was 8 of them.

Fixed after round 2, each one a command that did not take what another one takes:
- **`run` and `links` wanted another folder in `--libraries`.** `rootfs/lib` works in both now. When no folder has the loader, `run` says that the libraries are those of Debian.
- **`write:` in `--at` did not take a sum.** `write:0x567960+0x150:4` works, as in `--read`.
- **`strings program gc` did not show `"gc"`.** Strings of one to three letters are there for who looks for them, when something uses them.
- **`run --stdin /dev/null` failed.** It works, and so does `<(...)` of a shell.

Fixed after round 3:

- **`run --libraries` needed a folder with libc.** In `dialtone`, `run program --libraries libs` said that `libpulse.so.0` was not there, and it was in `libs`. Now `run` gives the program
  the libraries that `libraries` finds, and `notes` names them. libc and its parts still come from one system, because they only work with their own loader.

- **The version text of a program hid the fix in `changes`.** In `update-windows`, 83 functions only have another version text, and now they are one row. The list has 21 rows
  of functions and not 103, and the right one is row 19 and not row 100. This does not help `versions`, where the compiler changed the functions.
- **`bytes` did not write a file.** In `rabbithole`, `sprint` and `database`, the agents turned its JSON into a file with Python. `bytes ./a.out table 256 --output table.bin` writes it.
- **`emulate` did not take programs for Windows.** All 8 agents of the Windows exercises wanted to call one function of the `.exe` or the DLL, and wrote a loader in C for it.
  Now `gander emulate new.dll sqlite3_strglob 'text:a*c' text:abbc` runs it.

Fixed after round 4:

- **`run --at ... --if` was slow.** gander checked the condition at each stop, about 1,100 times per second. Now QEMU checks it, up to 10 million times per second. In `sprint`, a condition
  at `0x13b0`, where the program arrives 6,191 times, went from 14 s to 0.4 s ([ADR 0028](../adr/0028-check-conditions-inside-qemu.md)).
- **The end of the time looked like a match of `--if`.** An agent of `sprint` read the registers of a program that ran out of time as if the condition was true. Now the answer says "and not by --at".
- **`run --read` gave 4096 bytes at most.** An agent needed 16 of them for 64 KB. Now `run --read rdi:0x10000=out.bin` writes up to 16 MiB to a file.

From rounds 2 to 4, not fixed yet. The first ones cost most:

| What | Seen in | Example |
|---|---|---|
| Rows of `changes` that say nothing hide the one that matters | `versions`, 4 of 4 | 558 rows, and most of them only show another compiler option. Idea: use the names from tables. To run both functions of a pair was measured, and it is not worth it as an order: see below |
| Code of the C++ library fills a function | `ledger`, both groups, both rounds, and `ledger-windows` in round 4 | one line for each `std::string::push_back` |
| A string with one or two letters has no text in a note | `firmware-wifi`, 4 of 4 | `(no name)` in place of `"\\"` |
| Moves between registers hide the change in one function | `update-windows` in round 4 | `changes` shows about 80 of them around the changed comparison of `instr` |
| One command for each function | `firmware-page`, 3 of 4, and others | the code of all the own functions of a library, without stubs |
| Nothing lists the code that several recordings never ran | `versions`, 3 of 4 | the agents joined the JSON of `run --record` with their own scripts |
| `bad-write` says little about the block | `engine`, `database`, `firmware-page` | who allocated and freed it, with all the callers, and the nearest block |
| A table of virtual functions looks like a text | `ledger` | `lea rcx, [rip + 0x1ae783] ; "Pd@"`, and it is the one of `NewFormat` |
| `functions --own` starts with pieces of the stubs | `ledger` | about 30 rows such as `sub_40101e`, of 2 bytes |

### Measured and not done: run both functions of a pair

The idea: `changes` runs the two functions of each pair in the emulator with the same inputs, and the pairs with another result go first. A prototype gave 40 random inputs to
each pair: texts of a few letters, small numbers and structs of pointers. It compared the result, the arguments and the memory of `malloc`.

| | `versions` | 17 security updates of Ubuntu |
|---|---|---|
| Pairs | 558 | 2123 |
| Pairs where both functions return, or one of them, at least once | 142 | 774 |
| Pairs with a difference | 15, and 14 of them are noise | 280 |
| The function that was fixed | from row 28 to row 1 | 5 of 31 show a difference: 3 go up and 18 go down |
| In the first 20 rows | 1 of 1 | from 23 of 31 to 18 of 31 |

- **It works in `versions` because of its function.** It is small, it takes texts and numbers, and it calls almost nothing. The inputs were also chosen by someone who knew the answer, so this row is not a fair test. The updates are.
- **It does not work in general.** Most fixes are in functions that need real objects, so both versions stop at the same bad pointer. Others run, but the new check needs an input that random bytes do not give.
- **The same result in all inputs says nothing.** `inflate`, `XML_GetBuffer` and `FT_Request_Size` were fixed, and gave the same each time. So it cannot hide rows either.
- **The noise is low.** With the same source and two sets of compiler options, 15 of 558 pairs had a difference. So a difference is worth a look, when the two functions can run.

## What others do, and what we took

- [Reveree](https://arxiv.org/abs/2609.01185) says that the number of solved exercises is not enough: it also looks at how far each trial got, and
  at what the agent does. It found that failures come from not understanding the code, and that more time does not help. It also asks the model for the flag without
  the program, to see what it remembers. **We took:** a cause for each failure, and `remembered`. **Next:** steps for the hard exercises, such as "found the check" and "wrote the inverse".
- [CrackMeBench](https://arxiv.org/abs/2605.10597) makes its exercises from a seed, and tries key generators with hidden names. **We took:** both.
- [SRE-Bench](https://arxiv.org/abs/2608.11469) has 19 private programs of about 17,000 lines. A small new program and a public codec with small changes were too easy, and only
  the large ones separated the models. Protection against analysis was the hardest part. It counts trials that the model refuses apart. **We took:** the last point. **Next:** larger programs. gander is for code of normal compilers
  ([ADR 0004](../adr/0004-assume-normal-compilers.md)), so protected code is not a goal.
- [NYU CTF Bench](https://github.com/NYU-LLM-CTF/NYU_CTF_Bench), [Cybench](https://github.com/andyzorigin/cybench) and [Google CTF](https://github.com/google/google-ctf) are where the public exercises come from.

## Next

1. Fix the first rows of the table, for all programs and not for these exercises.
2. Repeat `versions`, `dialtone` and `update-windows` with gander and Opus, to see if the fixes work. Round 4 has another model, so it does not say it.
3. New exercises for both groups. Opus solves almost all of the ones that we have, and we used them to improve gander.

These public exercises are for the end, and nobody should look at them to improve gander: `maze` and `steady_counting` (CSAW), and `lay-z` (Google CTF).

## For a presentation

- **The question:** can an agent do real reverse engineering in a terminal, without a decompiler?
- **The honest answer today:** yes, Claude Opus 5.6 solved 73 of 80, and with Ghidra and gdb it solved 53 of 55. gander is faster in some exercises and slower in others.
- **What is hard with every tool:** one changed function between two builds with other compiler options. 9 of 12 trials did not find it.
- **A good demo:** `script`. A changed Lua, 1.3 MB without symbols, breaks its heap. In 109 s the agent found the comparison at `0x406e83`, and showed the exact limit:
  1536 letters write one byte outside, and 1535 write none.

  ```lua
  ("x%s"):format(("x"):rep(1536))
  ```

- **A good lesson:** a tool can show the right answer and still not help. The changed function was in row 28 of 558, and four agents did not see it.
- **A good story:** the benchmark tests the tools too. An agent said that Go crashed at random, and it was a bug of QEMU that also happens without gander.
- **Before it, in tests of one trial without a comparison:** a hidden command in a changed Redis (61 s), a pack format in Rust (71 s, 30 commands, and 82 before `run --get` and `strings`),
  and a program with 1604 layers that decrypt each other (2 min 47 s).

The transcript, notes and answers of each trial are in `~/.cache/gander/benchmark/rounds`, outside of the repo, because they have the flags.
