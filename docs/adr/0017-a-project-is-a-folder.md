# A project is a folder with the work of the user

All the steps of the plan are done.

A **Project** is a folder that the user makes with `gander project new`. It has what the user cannot compute again:

```
router/
  gander.json     the files of the project, by path and hash, and the options that the commands repeat
  edits.db        the names, comments, marks and declarations for all the files
  versions/       each version of each file, small, to compare it with the next one
  recordings/     and other folders, only when there is something to put in them
```

What gander can compute again stays in `~/.cache/gander` ([ADR 0012](0012-the-analysis-is-a-flat-file.md)).

## Why

- Before this, the work was in files named by a hash, in a folder that nobody sees. A copy of the folder has all the work.
- `--libraries` had to be in each command.
- A program that is built again has another hash, so its names and comments were gone.

## Rules

- **Nothing appears without asking.** Without a project, the edits are in `~/.local/share/gander`, as before.
- **gander finds it as git does**: `gander.json` in the current folder or in one above. `--project` says another one. The answer says which project it used.
- **Many programs, and none is the main one.** Inside a project, `httpd` means `rootfs/usr/sbin/httpd`. With two of them, gander shows both and asks for the path.
  A file in the current folder with that name goes first.
- **The files that the user reads are not copied**, unless `--copy` says so. A path inside the folder is relative. For a file outside of it,
  `gander.json` has the whole path, and the answers have a short one such as `../rootfs/bin/httpd`. When a file is not there, `gander project add` with its new
  path knows it by its hash. But a new build takes the place of the old file, and then there is nothing to compare. So `versions/` has each version without
  its debug information and compressed with zstd. The PDB that gave its names is next to it, because the names pair the functions of two versions.
- **Edits are only for this project.** A name in `libc` does not appear in the others. `project add` copies the edits that the file had, and the old ones stay.
- **A file outside of the project can be read, and not edited.** The error says how to add it, so an agent does not fill the project in silence.
- **A file that changed keeps its old edits.** `gander project update` takes them to the new one only where it is sure, and lists
  the others with their candidates. `gander.json` has the hashes of the earlier versions, and `edits.db` has their edits.
- **The user can give up on an edit.** A function can be gone, so nothing would ever take its name. `gander project discard` marks the edit in its own version, so
  nothing is lost, and `gander project restore` takes back those of a file.
- **It remembers** `--libraries`, `-I` and `-D`, when they are in `project new` or `project add`. A command adds its own ones to them.
- **A header inside the folder has a relative path**, also in the edits. So the declarations work after the folder moves, and without the compiler.
- **It never has something to run.** A project can come from another person, so `gander.json` and `edits.db` are input that can be damaged or hostile.
- One person and their agents write in it, with the rules of [ADR 0007](0007-user-edits-apart-from-analysis.md).

## Commands

```
gander project new [folder]       makes it
gander project add [file ...]     adds files or options. --copy puts the files inside
gander project remove <file>      takes a file out of the list, and keeps its edits
gander project update [file] [new file]     takes the new version of a file, and the edits to it
gander project discard <edit ...>  stops looking for a place for edits of earlier versions
gander project restore <file>     takes back what was discarded of a file
gander project                    the files, which ones changed or are not there, and how many edits wait for update
```

On the screen, `gander` without a file shows the files of the project, and `@` goes to another one. The place of a library that the user gives stays in the
project. A file that is not in it says so, and `a` adds it. For a file that changed, `a` does the same as `gander project update`.

## Questions about all the files

A folder in the place of the file means the files of the project there, such as `gander strings . password`. The folder of the project means all of them.

- **`gander uses . parse_packet`** goes from one file to another. It follows each import as the system does, so it says which file has the function that a program
  gets. A name that the user gave in the library is enough, also when the programs import it by another one.
- **A library is asked in each program that loads it.** In Debian 12, `bash` has its own `getenv`, so the calls of `libtinfo` go to it in `bash`, and to `libc` in
  the others. gander shows both.
- **The files of the project are libraries of each other**, before the places of `--libraries`.
- gander opens one file at a time, and saves each analysis.

Measured with 42 files of Debian 12 (python, perl, openssl, libcrypto, libz3 and others): `uses . inflate` takes 4 seconds the first time and 1 second after
that. `memcpy`, which 2,800 places use, takes 18 seconds and then 6. For 10 names, the 352 calls in 40 of the files were the same as those of `objdump`.

## How `update` finds a function again

A name on the wrong function is worse than none, so these are the only reasons. They are in this order, and each one can give more of the last kind:

1. Somebody gave both the same name. So the user can solve a doubtful function with `rename`, and then its comments, its mark and its types go too.
2. The files give both the same symbol, and nothing else has it.
3. Their code is equal, without the addresses, and nothing else has it. The texts of the strings and the names of the imports count. A function with fewer
   than 8 instructions needs reason 4.
4. A function that is the same uses both at the same place. They must also have code in common, and no other free function can be more alike. Dropbear 2024
   does not have `buf_put_dss_pub_key` any more, and its caller uses `buf_put_rsa_pub_key` there.

A comment in code that changed goes to an instruction only when the two before it and the two after it are the same too. A `reviewed` mark goes only with equal
code, because nobody read the new one.

Measured with programs built twice with GCC 12 `-O2`. Their static symbols were hidden from gander, and then used to check:

| Program | Functions in both | Found | Wrong |
| --- | --- | --- | --- |
| Lua 5.4.6, 5.4.7 | 696 | 664 | 0 |
| SQLite 3.45.1, 3.45.3 | 2137 | 1893 | 0 |
| SQLite 3.45.3, 3.46.0 | 2140 | 1870 | 0 |
| Redis 7.2.4, 7.2.5 (most have a dynamic symbol) | 4186 | 4138 | 0 |
| nginx 1.24.0, 1.26.1 | 1531 | 1225 | 0 |
| nginx 1.26.1, 1.26.2 | 1551 | 1399 | 0 |
| BusyBox 1.36.0, 1.36.1 | 2941 | 2859 | 0 |
| Dropbear 2022.83, 2024.85 | 587 | 518 | 0 |
| Ninja 1.11.1, 1.12.1 (C++) | 450 | 222 | 0 |

- The others are doubtful, also those that really changed. The user sees only the ones that have edits.
- Two functions had another name and were right: one of Lua that the authors renamed, and one of the C++ library that returns something else now.
- In code that changed, the source line of the instruction was another one for 0.3% of the places or less. Most were lines that the compiler had mixed.
- With another level of optimization (`-O2` and then `-O3`), it finds less, and 3 of 6,150 functions were wrong. One of them was a small function that is now
  inside of its caller, and another one with almost the same code was called there.

This is what [Version Tracking](https://github.com/NationalSecurityAgency/ghidra/blob/master/Ghidra/Features/VersionTracking/src/main/help/help/topics/VersionTrackingPlugin/VT_Workflow.html)
of Ghidra does: first the exact matches, and then the references from them. [BinDiff](https://www.zynamics.com/bindiff/manual/) also matches by the shape of the
code and of the graph of calls, with a confidence for each match. That finds more, and some are wrong, so here such a function is only a candidate.

## Plan

1. The debug information in the cache, so that a second command on a large program is fast.
2. `new`, `add` and `remove`, with the edits and the options, for the commands.
3. The screen.
4. `update`.
5. Questions about all the files, such as who uses `parse_packet`.

## Considered options

- **Keep only the hashes of the functions, and not the file**: smaller. But a better way to compare would not work for the versions from before.
- **One SQLite file for all**: easy to copy. But the tables of a large program have hundreds of megabytes, and SQLite is slower than a file for more than about
  [100 KB](https://www.sqlite.org/intern-v-extern-blob.html).
- **One file that opens into many**, as [IDA](https://github.com/nlitsme/idbutil/blob/master/IDB-FORMAT.md) does: after a crash, the parts stay and
  [stop the next start](https://github.com/mandiant/capa/issues/2950).
- **Numbered files**, as [Ghidra](https://github.com/NationalSecurityAgency/ghidra/blob/master/GhidraDocs/GhidraFilesystemStorage.html) has: nobody can read the folder without the tool.
- **A list of commands to run again**, as radare2 had: [Rizin](https://rizin.re/posts/introducing-projects/) says that it gave damaged data without an error.
- **The cache inside the project**: too large to copy, and two projects can use the same `libc`.
- **Edits as text, for git to merge**: only useful with several people. git can keep `edits.db`, but it cannot merge two versions. Each edit says who made it and when, so a
  command could merge them later.
