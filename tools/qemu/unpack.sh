#!/bin/sh
# Puts the files of the image with our QEMU in src/debugger/qemu/unpacked, for Linux without Docker.
# usage: tools/qemu/unpack.sh [amd64|arm64] [folder]. It needs Docker, so run it on another computer and copy the folder.
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
[ $# -gt 0 ] && export DOCKER_DEFAULT_PLATFORM="linux/$1"
folder=${2:-$root/src/debugger/qemu/unpacked}
name=$(cd "$root" && bun -e 'import { imageName } from "./src/debugger/qemu/startQemu.ts"; console.log(await imageName())')
[ ! -e "$folder" ] || { echo "$folder is there already. Remove it first"; exit 1; }
# Without a name, because the image that gander uses can be the one of another processor.
image=$(docker build -q "$root/src/debugger/qemu")
container=$(docker create "$image")
trap 'docker rm "$container" >/dev/null' EXIT
mkdir -p "$folder"
docker export "$container" | tar -xf - -C "$folder" etc usr start.sh
# Docker writes these ones when it starts a container.
printf '127.0.0.1\tlocalhost\n::1\tlocalhost\n' >"$folder/etc/hosts"
echo gander >"$folder/etc/hostname"
rm -rf "$folder/usr/share/doc" "$folder/usr/share/man" "$folder/usr/share/locale" "$folder/usr/share/info"
echo "$name" >"$folder/image-name"
du -sh "$folder"
