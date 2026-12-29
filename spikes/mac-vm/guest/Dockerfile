# Builds the kernel and the disk of the virtual machine: `docker build --build-context files=<unpacked> -o out guest`.
FROM debian:trixie-slim AS tools
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends bc bison ca-certificates curl flex gcc libc6-dev libelf-dev libssl-dev make perl squashfs-tools xz-utils >/dev/null

FROM tools AS kernel
ARG LINUX=6.18.71
WORKDIR /linux
RUN curl -fsSLO https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-$LINUX.tar.xz && curl -fsSL https://cdn.kernel.org/pub/linux/kernel/v6.x/sha256sums.asc | grep " linux-$LINUX.tar.xz$" | sha256sum -c && tar -xf linux-$LINUX.tar.xz --strip-components=1 && rm linux-*.tar.xz
COPY config /config
RUN make -s tinyconfig && ./scripts/kconfig/merge_config.sh -m .config /config >/dev/null && make -s olddefconfig \
  && grep '^CONFIG.*=y' /config | while read -r line; do grep -qx "$line" .config || echo "NOT SET: $line"; done | tee /missing
RUN make -s -j"$(nproc)" Image && cp .config /kernel.config

FROM tools AS disk
COPY --from=files . /disk
COPY init.c /
RUN gcc -O2 -Wall -Werror -static -s -o /disk/init /init.c && mkdir -p /disk/dev /disk/proc /disk/sys /disk/mnt /disk/shares \
  && mksquashfs /disk /disk.squashfs -all-root -comp zstd -Xcompression-level 19 -b 128K -quiet -no-progress

FROM scratch
COPY --from=kernel /linux/arch/arm64/boot/Image /kernel.config /missing /
COPY --from=disk /disk.squashfs /
