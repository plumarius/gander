# `gander run` on macOS without Docker

A throwaway prototype for one decision: can gander start our QEMU in a small Linux of its own, with Virtualization.framework, or does it stay with Docker?
**It can.** It starts in 0.23 s, and the program gives the same output as with Docker.

`vm.swift` takes the same words as `docker run`, so gander runs without any change when `out/bin` is the first folder of `PATH`:

```sh
./build.sh                       # the kernel, the disk and the program. It needs Docker only to build
PATH=$PWD/out/bin:$PATH gander run ../../tests/fixtures/debugger/isolated -- 8080
VM_TIMES=1 VM_LOG=1 out/bin/docker run ...    # when each step was done, and what the kernel writes
```

Each run has its own machine: Linux 6.18.71 with only what QEMU needs (`guest/config`), the files of `tools/qemu/unpack.sh` in a read-only
disk, and `guest/init.c`, which puts the shared folders where Docker would. There is no network device. The Mac and the machine talk through vsock.

## Measured on 2026-12-29

M1 Max, macOS 27.2.1, OrbStack already running, load of about 7 from other work. 20 runs of each, in turns (`measure.py`, `extra.py`).

| | Docker (OrbStack) | Machine |
|---|---|---|
| until the debugger hears from QEMU | 96 ms (84 to 116) | 227 ms (222 to 249) |
| all of `gander run isolated` | 334 ms (320 to 361) | 429 ms (418 to 444) |
| first start of a new copy, 3 copies | - | 394 to 644 ms |
| read all registers, median of 2000, 3 turns | 153 to 172 us | 133 to 140 us |
| a loop in sh, 3 turns | 12.7 to 12.9 s | 12.7 to 15.2 s |
| 200 MB from a shared folder | 2.2 s | 2.2 s |
| tests that use the image | 126 of 126 | 126 of 126 |

- Time: about 110 ms are the start of the machine by macOS, 70 ms the kernel, and 30 ms `init`, `start.sh` and QEMU. The number of processors and the memory change little.
- Memory: 61 MB for a machine of 1 GB with the program stopped, and 8 MB for the command. It grows with what the program uses (368 MB after it wrote 300 MB in /tmp), and all goes back at the end.
  Docker has one machine for all containers, so there is no fair number for one run.
- Download: 10.8 MB as tar.gz (7.9 the disk, 2.9 the kernel). It takes the place of the image, which is 9.5 MB.
- Shared folders (`shares.py`): read-only, odd names, private files, links, 200 MB, and changes just before and during the run work as with Docker.
  One difference: a file that the user cannot read gives "No such file" and not "Permission denied".
- 12 machines at the same time work. No machine is left after SIGKILL of gander or of the command.

## What the real one must know

- When the Mac ends one direction of a vsock connection, what still comes in the other one is lost. So stdin has its own connection.
  With one for both, the recordings of `--record` came back empty, because gander closes stdin first.
- The size of the memory is fixed at the start, so a program that needs more than that fails. Docker gave 15.7 GB here.
- With `curl` and `tar`, as `scripts/install.sh` does, it starts. A package from a browser has the mark `com.apple.quarantine`, `tar` gives it to each
  file, and macOS then stops the program, because its signature is only ad hoc. The emulator of gander has the same problem today, and Bun does not.
  `xattr -dr com.apple.quarantine <folder>` fixes it, but only before the first start: a file that macOS stopped once has to be copied again.
  The real fix is a signature with a Developer ID and the notarization of Apple. The mark was put by hand here, not by a real browser.
- Macs with Intel are out: they keep Docker.
- Not tried: other versions of macOS, folders that macOS protects such as Documents, and runners of CI, which are virtual machines too.
- The kernel is GPL 2, so whoever publishes it publishes its source and `guest/config` too, as for QEMU now. Its security updates would be our work.
