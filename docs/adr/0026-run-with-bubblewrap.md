# On Linux, `run` can use bubblewrap in the place of Docker

`gander run` needs our QEMU, the libraries of a usual Linux, and a place where the program cannot do harm. Docker gives all three, but many servers and virtual machines
do not have it. There, gander starts the same files with bubblewrap, which Flatpak uses: `tools/qemu/unpack.sh` takes them out of the image, and `bubblewrap.ts` puts
them in the same places. So the program sees the same with both, and the same tests run with both.

gander uses bubblewrap first, when the files are there and it works. A computer can have a Docker that does not run, or that the user cannot use.

## Considered options

- **Start QEMU without anything around it**, as before with the QEMU of the system. The program could write in any folder of the user and use the network, and half of the options of `run` did not work.
- **A sandbox of our own**, with namespaces or Landlock. Ubuntu lets only known programs make a namespace for users, so ours would not work there either. Landlock does not give the program its own files.
- **`unshare` and `chroot`**: they need a script that does what bubblewrap already does, and that many people have read.

## Consequences

- When bubblewrap cannot isolate the program, gander does not run it, and says why and what to do. gander tries it before each run, because no setting says it for all systems.
- `--root` needs gander as root. A user can only give the program one user, and a server that changes its user needs more.
- With `sudo gander`, the program is the user who typed it and not root, also in Docker. So it can read a private folder of that user, and it has less power. When only root can read the program, it is root without what root can do.
- As root there is no namespace for users, as in Docker. A program of root could then write in `/proc/sys`, which is the one of the computer, so gander makes it read-only, and hides the parts of `/proc` that Docker hides.
- The user of the program is not root in the network of bubblewrap. A first bubblewrap makes the network and lets everybody have the ports under 1024, and a second one has the program. The profile of AppArmor of newer Ubuntu does not let a bubblewrap start another one. There is only one then, and those ports do not work.
- The limit of processes is `prlimit` for a user. Before Linux 5.14 it also counts what the user has outside, so there is none. The system does not count those of root, so for root the limit comes
  from systemd, and without systemd there is none.
- In a usual container, bubblewrap cannot isolate anything, so gander does not run programs there.
