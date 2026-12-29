# The machine that runs QEMU on a Mac without Docker: a kernel with only what it needs, and a disk with the files of the image of QEMU.
# tools/qemu/machine.ts builds it, or downloads what CI published. `IMAGE` is the image of QEMU.
ARG IMAGE=scratch
FROM $IMAGE AS files

FROM debian:trixie-slim AS tools
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends bc bison ca-certificates curl flex gcc libc6-dev libelf-dev libssl-dev make perl squashfs-tools xz-utils >/dev/null

FROM tools AS linux
ARG LINUX=6.18.71
ARG SHA256=d11c81147c62c5e79497a5b21c53e157cc76ffca768b677f52d8433664896536
WORKDIR /linux
RUN curl -fsSL -o /linux.tar.xz https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-$LINUX.tar.xz \
  && echo "$SHA256  /linux.tar.xz" | sha256sum -c && tar -xf /linux.tar.xz --strip-components=1
COPY linux.config /linux.config
# An option that needs another one is left out without a word, so each one is looked for at the end.
RUN make -s tinyconfig && ./scripts/kconfig/merge_config.sh -m .config /linux.config >/dev/null && make -s olddefconfig \
  && grep '^CONFIG' /linux.config | while read -r line; do grep -qx "$line" .config || { echo "$line is not in the kernel" >&2; exit 1; }; done
RUN make -s -j"$(nproc)" Image

FROM tools AS disk
COPY --from=files /etc /disk/etc
COPY --from=files /usr /disk/usr
COPY --from=files /start.sh /disk/start.sh
COPY init.c packages.sh /
# init has a part of these two inside.
RUN sh /packages.sh libc6-dev libgcc-14-dev && cp -a /about/doc/. /disk/usr/share/doc/
COPY --from=linux /linux/COPYING /linux/LICENSES/preferred/GPL-2.0 /disk/usr/share/doc/linux/
RUN gcc -O2 -Wall -Werror -static -s -o /disk/init /init.c && mkdir /disk/dev /disk/limits /disk/mnt /disk/proc /disk/shares \
  && printf '127.0.0.1\tlocalhost\n::1\tlocalhost\n' >/disk/etc/hosts && echo gander >/disk/etc/hostname \
  && mksquashfs /disk /disk.squashfs -all-root -comp zstd -Xcompression-level 19 -quiet -no-progress

# The exact source of the kernel and of what `init` has inside. CI publishes it next to the machine: `docker build --target source`. The image of QEMU has its own.
FROM debian:trixie-slim AS sources
COPY --from=disk /about/sources /list
RUN sed -i 's/^Types: deb$/Types: deb-src/' /etc/apt/sources.list.d/debian.sources && apt-get update -qq \
  && mkdir -p /source/debian && cd /source/debian && apt-get source -qq --download-only $(cat /list)
COPY --from=linux /linux.tar.xz /source/
COPY Dockerfile init.c linux.config packages.sh /source/gander/

FROM scratch AS source
COPY --from=sources /source /

FROM scratch
LABEL org.opencontainers.image.source=https://github.com/plumarius/gander
COPY --from=linux /linux/arch/arm64/boot/Image /kernel
COPY --from=disk /disk.squashfs /disk
