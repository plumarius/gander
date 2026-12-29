# gander has its own QEMU

`gander run` needs things that QEMU does not have: a debugger that stays after `fork` and `exec`, and a counter for each block that
runs. They cannot be outside of QEMU. So we have a repo with the history of QEMU, where a branch adds one commit for each change to a
release. `tools/qemu/writePatches.sh` writes them to `src/debugger/qemu/patches`, and the image is built from these.

```
v10.0.17
  gdbstub: let one thread at a time talk with the debugger
  linux-user: keep the debugger after exec
  tcg: count how many times each block of a file runs
```

## Considered options

- **`sed` on the source of Debian**, as we had. Debian can change its version at any time, and then nobody can build the image. The changes were hard to read.
- **Plugins of QEMU**: they can count blocks and look at memory, but they cannot change the debugger. They also see addresses and not files.
- **The image takes our repo**: it needs a public one. With patches, anybody can build the image today.

Debian and Homebrew keep their changes in the same way.

## Consequences

- The image has the exact commit of QEMU, so it does not change by itself. We have to look for new releases of 10.0 with security fixes.
- QEMU is one static file, and the image has only what a program can use: the libraries for x86-64, `busybox`, `bash`, and what `start.sh` and bubblewrap need. It has 8 MB compressed. With all of Debian and the
  usual build it had 41 MB, and most programs ran slower. musl was as fast as glibc, but it changes details of QEMU, such as how much of a file it gives to the debugger at once.
- For a new version: `git rebase --onto v10.0.18 v10.0.17` in the repo, the new commit in `ARG QEMU` of the Dockerfile, and the script.
- The patches have the license of QEMU, GPL 2 or later. They are only used to build another program, and gander talks with it through a pipe.
- QEMU does not take large changes that an LLM wrote, and a person must write the message of each one. So most of ours stay here.
