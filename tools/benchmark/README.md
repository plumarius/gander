# The benchmark

Agents solve reversing exercises, with gander and with the usual tools, and a script checks the answers. The reasons, the
results and what we learned are in [docs/design/benchmark.md](../../docs/design/benchmark.md).

```sh
bun tools/benchmark/main.ts prepare <folder> relay 1               # makes two folders, one for each group of tools, and prints them
bun tools/benchmark/main.ts grade <folder> t001 <transcript.jsonl> # checks the answer and adds a row to results.jsonl
bun tools/benchmark/main.ts report [<case>...]                     # one table for each model, that compares both groups
```

To run a trial, give an agent only this, and nothing about the case:

> Do the task in `<folder>/gander/t001/TASK.md`. Read that file first and follow its rules exactly. Your folder is `<folder>/gander/t001`.

- `cases.json` has the exercises. The public ones have an address and a hash, and their files are downloaded. The answer is
  only there as a SHA-256, so that no agent finds it here.
- `cases/` has the source of our own exercises. `sh build.sh <seed> <lua-5.4.7> <out>` builds them on Linux. Another seed gives
  other numbers, protocols and formats, so an answer that somebody published does not help. `solution.py` shows that each one can be solved.
- `cases/build-hard.sh` builds the hard cases, from the sources of SQLite, MuJS and Janet and from our own. `finish-hard.sh` runs after it, on
  x86-64, and `try-hard.py` gives right and wrong answers to `check.py`, and says if it takes only the right ones.
- `cases/check.py` runs on Linux and says if an answer is right. It tries names and files that the agent did not see.
- `bin/` has the tools that the agents get. They write each command to `state/commands.tsv`.
- `results.jsonl` has one row for each trial. It never has a flag.

## What it needs

An x86-64 Linux that `ssh` reaches as `gander-local`, with the output of `build.sh` in `~/bench/out`, a copy of `cases` in `~/bench`, and a user `agent`
without rights, who cannot read `~/bench`. It has gdb, strace, ltrace, radare2, gcc, rsync and python3-z3. And these variables:

```sh
export VM_CONFIG=<ssh config>  GHIDRA=<folder of Ghidra>  JAVA_HOME=<JDK>  TRIAL_PYTHON=<python with z3, numpy and angr>
export DOCKER_CONTEXT=<what "docker context ls" shows for the one that runs QEMU>
```

The hard cases need the compiler for x86-64 with its address sanitizer. They build in a container of Debian 13 too, with `CROSS=x86_64-linux-gnu-`.

The cases for Windows build with zig: `cases/build-windows.sh`, then `finish-windows.sh` on x86-64 Linux, and `try-windows.py` checks `check.py`. No group
can run them.

Copy the output of these scripts to `~/.cache/gander/benchmark/built` too, but without `checks`.

## To keep the numbers honest

- Both groups get the same question, rules and model. Only the tools change. Do not add the trials of two models.
- Run at least three trials of each case. One can be luck.
- Read the rows with something in `suspicious`: they may have broken a rule. The check only looks for words, so most are nothing.
- For a trial that fails, read its transcript and write the `cause` by hand. It starts with `tools`, `guide`, `agent` or `case`.
- Do not fix gander for one case. Fix what many programs need, and measure again with cases that nobody used to improve it.
