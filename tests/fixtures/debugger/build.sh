#!/bin/sh
# Builds the programs on Linux with gcc. The sessions in this folder are of these binaries, so record them again after it:
#   GANDER_RECORD="ssh linux" bun test src/engine/debugging src/tui/run/debug.test.tsx
# It needs gdbserver there, and the programs in the folder where ssh starts.
set -eu
cd "$(dirname "$0")"
for name in program threads; do
  gcc -Og -g0 -fno-inline -Wl,--build-id "$name.c" -o "$name"
done

# "crash", "small", "signals" and "racing", and their sessions, are of QEMU, with an image of Debian 13 that has qemu-user, socat and gcc-x86-64-linux-gnu:
#   docker run --rm -v "$PWD:/w" -w /w <image> x86_64-linux-gnu-gcc -Og -g0 -fno-inline -Wno-use-after-free -Wl,--build-id crash.c -o crash
#   docker run --rm -v "$PWD:/w" -w /w <image> x86_64-linux-gnu-gcc -O0 -g -nostdlib -static -fno-stack-protector -Wl,--build-id small.c -o small (and the same for signals, racing and oneline)
#   GANDER_RECORD="docker run --rm -i -v $PWD:/w -w /w <image> sh -c" bun test --timeout 30000 src/engine/debugging/plainServer.test.ts src/engine/debugging/runProgram.test.ts
# "forks", "service", "starter", "leaves", "writes", "heap", "server", "network", "isolated", "limits", "conditions" and "pieces" run in the real QEMU: docker run --rm --platform linux/amd64 -v "$PWD:/w" -w /w gcc:13 gcc -g -O1 forks.c -o forks (and the same for service, starter, leaves, writes, heap, server, network, isolated, limits, conditions and pieces)
# "loud" too: gcc:13 gcc -g -O1 -nostdlib -static -fno-stack-protector -fno-delete-null-pointer-checks -Wl,--build-id loud.c -o loud
# "family" too: gcc:13 gcc -g -O1 -pthread family.c -o family
# "chosen" too: gcc:13 gcc -g -O1 -nostdlib -static -fno-stack-protector -Wl,--build-id chosen.c -o chosen
# "copies" too: gcc:13 gcc -g -O1 -fPIE -pie copies.c -o copies. With -DOLD it is copies-old
# The session of "racing" needs the QEMU of gander, because the one of Debian hangs with two threads:
#   GANDER_RECORD="docker run --rm -i -v $PWD:/w -w /w --entrypoint sh gander-qemu:<hash> -c" bun test --timeout 30000 src/engine/debugging/runProgram.test.ts -t "two threads"
# "stores" too: gcc:13 gcc -O0 -g -nostdlib -static -fno-stack-protector -Wl,--build-id stores.c -o stores. Its session is of a real processor:
#   GANDER_RECORD="ssh linux" bun test src/engine/debugging/watches.test.ts -t "a processor"
