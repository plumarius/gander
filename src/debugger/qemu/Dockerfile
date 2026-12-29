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
# One file that needs no library: programs run faster than with the usual build, and it starts on any Linux. The rest takes out what gander does not use.
RUN ./configure --target-list=x86_64-linux-user --static --enable-lto --disable-debug-info --enable-trace-backends=nop --extra-cflags="-ffunction-sections -fdata-sections" --extra-ldflags=-Wl,--gc-sections \
  --without-default-features --disable-system --disable-tools --disable-docs --disable-install-blobs >/dev/null && { ninja -C build qemu-x86_64 >/log || { tail -30 /log; exit 1; }; } && strip build/qemu-x86_64
COPY relay.c talk.c /source/
RUN for name in relay talk; do gcc -O2 -Wall -Werror -static -s -o /source/gander-$name /source/$name.c || exit 1; done
# The licenses of what those three programs have inside, and the names of their sources for the stage `sources`.
COPY packages.sh /
RUN sh /packages.sh libc6-dev libgcc-14-dev libglib2.0-dev libpcre2-dev libsysprof-capture-4-dev && mkdir /about/doc/qemu && cp COPYING COPYING.LIB LICENSE /about/doc/qemu/

# The files of the image, and nothing else of Debian. busybox has the usual commands, which a program can start. bubblewrap.ts and start.sh need the others.
FROM debian:trixie-slim AS files
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends busybox-static libatomic1-amd64-cross libc6-amd64-cross libstdc++6-amd64-cross >/dev/null
# This shell is the one that `system` starts. With one of the same processor, QEMU also has what it runs.
RUN dpkg --add-architecture amd64 && apt-get update -qq && cd /tmp && apt-get download -qq dash:amd64 && dpkg -x dash_*.deb dash && mkdir /usr/x86_64-linux-gnu/bin && cp dash/usr/bin/dash /usr/x86_64-linux-gnu/bin/sh
RUN mkdir -p /files/usr/bin /files/usr/sbin /files/usr/lib /files/etc && cd /files \
  && for name in $(busybox --list); do ln -s busybox usr/bin/$name; done \
  && for name in busybox bash dash env prlimit setpriv; do rm -f usr/bin/$name && cp $(command -v $name) usr/bin/ || exit 1; done && ln -sf dash usr/bin/sh \
  && for file in $(ldd usr/bin/bash usr/bin/env usr/bin/prlimit usr/bin/setpriv | grep -o '/[^ ]*\.so[^ ]*' | sort -u); do to=usr${file#/usr}; mkdir -p "$(dirname "$to")" && cp -L "$file" "$to" || exit 1; done \
  && cp -a --parents /usr/x86_64-linux-gnu /usr/lib/locale/C.utf8 /usr/lib/os-release /etc/debian_version /etc/group /etc/nsswitch.conf /etc/os-release /etc/passwd . \
  && for name in bin lib lib64 sbin; do [ ! -e /usr/$name ] || { mkdir -p usr/$name && ln -s usr/$name $name; }; done \
  && mkdir -p dev home mnt opt proc root run/lock srv sys tmp var/cache var/lib var/log var/spool var/tmp && ln -s /run var/run && ln -s /run/lock var/lock && chmod 1777 tmp var/tmp run/lock && chmod 700 root
COPY packages.sh /
RUN sh /packages.sh bash busybox-static coreutils dash libatomic1-amd64-cross libc6-amd64-cross libgcc-s1-amd64-cross libstdc++6-amd64-cross util-linux \
  $(ldd /usr/bin/bash /usr/bin/env /usr/bin/prlimit /usr/bin/setpriv | grep -o '/[^ ]*\.so[^ ]*' | sort -u | while read -r file; do dpkg -S "$file" 2>/dev/null || dpkg -S "/usr$file"; done | grep -v ^diversion | cut -d: -f1 | sort -u) \
  && mkdir -p /files/usr/share && cp -a /usr/share/common-licenses /files/usr/share/

# The exact source of every program of the image, which their licenses ask for. CI publishes it next to the image: `docker build --target source`.
FROM debian:trixie-slim AS sources
COPY --from=build /about/sources /list/build
COPY --from=files /about/sources /list/files
RUN sed -i 's/^Types: deb$/Types: deb-src/' /etc/apt/sources.list.d/debian.sources && apt-get update -qq \
  && mkdir -p /source/debian && cd /source/debian && apt-get source -qq --download-only $(cat /list/* | sort -u)
COPY --from=build /source/qemu /tree/qemu
RUN tar -czf /source/qemu.tar.gz --exclude=qemu/.git --exclude=qemu/build -C /tree qemu
COPY Dockerfile packages.sh relay.c start.sh talk.c /source/gander/
COPY patches /source/gander/patches

FROM scratch AS source
COPY --from=sources /source /

FROM scratch
LABEL org.opencontainers.image.source=https://github.com/plumarius/gander
COPY --from=files /files /
COPY --from=build /about/doc /usr/share/doc/
COPY --from=files /about/doc /usr/share/doc/
COPY --from=build /source/qemu/build/qemu-x86_64 /source/gander-relay /source/gander-talk /usr/bin/
COPY start.sh /start.sh
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ENTRYPOINT ["/bin/sh", "/start.sh"]
