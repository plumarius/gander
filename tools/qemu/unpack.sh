#!/bin/sh
# Puts the files of the image with our QEMU in src/debugger/qemu/unpacked, for Linux without Docker.
# usage: tools/qemu/unpack.sh [amd64|arm64] [folder]. It needs Docker, so run it on another computer and copy the folder.
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
[ $# -gt 0 ] && export DOCKER_DEFAULT_PLATFORM="linux/$1"
folder=${2:-$root/src/debugger/qemu/unpacked}
name=$(bun "$root/tools/qemu/imageName.ts")
[ ! -e "$folder" ] || { echo "$folder is there already. Remove it first"; exit 1; }
# The published image by its hash, or a new one without a name: the name is for the image of this processor, and this can be for another one.
if hash=$(docker buildx imagetools inspect "$name" --format '{{.Manifest.Digest}}' 2>/dev/null); then
  image=${name%:*}@$hash
  docker pull -q "$image" >/dev/null
else
  image=$(docker build -q "$root/src/debugger/qemu")
fi
container=$(docker create "$image")
trap 'docker rm "$container" >/dev/null' EXIT
mkdir -p "$folder"
docker export "$container" | tar -xf - -C "$folder" etc usr start.sh
# Docker writes these ones when it starts a container.
printf '127.0.0.1\tlocalhost\n::1\tlocalhost\n' >"$folder/etc/hosts"
echo gander >"$folder/etc/hostname"
echo "$name" >"$folder/image-name"
du -sh "$folder"
