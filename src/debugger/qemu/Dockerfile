# QEMU for programs of Linux x86-64, with the usual libraries of such a program.
# It is QEMU 10.0.17 with `patches/`, one for each change, and the first lines of each one say why. They come from a repo of our own:
# change that one, and then run tools/qemu/writePatches.sh. The patches have the license of QEMU, GPL 2 or later.
# relay.c and talk.c are ours. The first one puts the connections of all the processes in one, and the other one talks with the program through the network.
FROM debian:trixie-slim AS build
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends ca-certificates git gcc libc6-dev linux-libc-dev libglib2.0-dev meson ninja-build pkg-config python3-distlib python3-venv >/dev/null
ARG QEMU=f6702dfd535b00130015ecef6995c40b71e474ab
WORKDIR /source/qemu
RUN git init -q && git fetch -q --depth 1 https://gitlab.com/qemu-project/qemu.git $QEMU && git checkout -q FETCH_HEAD
COPY patches /source/patches
RUN git apply /source/patches/*.patch
RUN ./configure --target-list=x86_64-linux-user --without-default-features --disable-system --disable-tools --disable-docs --disable-install-blobs >/dev/null && { ninja -C build qemu-x86_64 >/log || { tail -30 /log; exit 1; }; }
COPY relay.c talk.c /source/
RUN gcc -O2 -Wall -Werror -o /source/gander-relay /source/relay.c && gcc -O2 -Wall -Werror -o /source/gander-talk /source/talk.c

# The shell is the one that `system` starts. With one of the same processor, QEMU also has what it runs.
FROM debian:trixie-slim
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends libatomic1 libglib2.0-0t64 socat libatomic1-amd64-cross libc6-amd64-cross libstdc++6-amd64-cross >/dev/null && dpkg --add-architecture amd64 && apt-get update -qq && cd /tmp && apt-get download -qq dash:amd64 && dpkg -x dash_*.deb dash && mkdir /usr/x86_64-linux-gnu/bin && cp dash/usr/bin/dash /usr/x86_64-linux-gnu/bin/sh && rm -rf /tmp/dash* /var/lib/apt/lists/*
COPY --from=build /source/qemu/build/qemu-x86_64 /source/gander-relay /source/gander-talk /usr/bin/
COPY start.sh /start.sh
ENTRYPOINT ["/bin/sh", "/start.sh"]
