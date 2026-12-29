# On macOS, `run` starts a virtual machine of its own

`gander run` needs a Linux, and on a Mac only Docker or Podman gave it one. Now gander has a small one: a kernel with only what our QEMU needs, a read-only
disk with the files of the image, and a program in Swift that starts them with Virtualization.framework. Each run has its own machine, which ends with the program.

```
gander -> gander-machine (Swift) -> Linux -> init -> start.sh -> QEMU -> the program
```

gander uses the machine first, when its files are there and macOS can start one, and Docker or Podman if not. It is only for Macs with Apple silicon. Those with Intel keep Docker.
The prototype in `spikes/mac-vm` has the measures: 0.45 s for a whole `gander run`, and 0.33 s with a Docker that already runs. The tests that use the image pass with both.

## How it works

- `gander-machine` gets the same facts as the other two runners (`Isolated`): the folders, the user, the capabilities and the variables. Its stdin, stdout and stderr are those of `start.sh`, so the rest of gander sees no difference.
- There is no network device. The Mac and the machine talk through vsock, and each port takes one connection, the one of `init`. `init` calls from a number that only root can have, and not the root of `--root`. So the program cannot open one.
- The shared folders are read-only twice: for macOS, and for the Linux inside.
- `init` does what Docker did: its own processes, no capabilities but those of `--root`, a limit of processes with a cgroup, which also counts those of root, and `/proc/sys` that nobody can change.
- The machine has up to 4 GB. macOS only gives it what the program uses, and gets all back at the end.

## Where the files come from

- CI builds the kernel and the disk on Linux, because the runners for macOS have no Docker, and publishes them as `ghcr.io/plumarius/gander-machine:<hash>`. The hash is of the files that make them and of the
  image with QEMU, so they always go together. The Dockerfile has the SHA-256 of the source of the kernel. `<hash>-source` has the exact source of the kernel, which its license asks for.
- The package for macOS on ARM64 has them, as those for Linux have the files of QEMU. They add about 11 MB, and nothing is downloaded later.
- `pack.ts` compiles `gander-machine` and signs it on the Mac. From the source of gander, `tools/qemu/machine.ts` does the same and downloads the rest. Without that, gander uses Docker.

## Considered options

- **Only Docker**, as before. Who only wants to run one program has to install it, and keep it running.
- **Download the files at the first run.** The package is smaller, but the first run needs the network, and gander needs code to talk with the registry.
- **One machine that stays for all runs.** It saves about 0.2 s, but a program could leave something for the next one, and gander would have to know when to end it.
- **Apple's `container`, Lima or vfkit.** They also start a Linux with this framework, but the user has to install them, or we have to ship and update them. Ours is about 170 lines of Swift and 220 of C.
- **QEMU for macOS.** Its user mode only works on Linux.

## Consequences

- We have to look for new releases of Linux 6.18 with security fixes, as for QEMU. The kernel is also what keeps the program inside.
- When the Mac ends one direction of a connection of vsock, what still comes in the other one is lost. So stdin, stdout and stderr have one each.
- The signature is ad hoc. After `curl`, as in `scripts/install.sh`, macOS starts the program. It stops one that a browser downloaded, as it does today with the emulator. Only a paid account of Apple fixes it.
- The runners of CI are virtual machines too, and perhaps they cannot start another one. Then CI only checks that the package has the files, and the tests with the machine run on a Mac before each release.
- With `sudo`, gander uses Docker. macOS would read the folders as root, and the program could get files that its user cannot read.
- A file that the user cannot read gives "No such file" there, and "Permission denied" with Docker.
