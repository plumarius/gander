#!/bin/sh
# Builds all in out/: the kernel and the disk with Docker, and the program for the Mac with swiftc and a signature of this computer only.
set -eu
cd "$(dirname "$0")"
export DOCKER_CONTEXT=orbstack
[ -d out/unpacked ] || { mkdir -p out && ../../tools/qemu/unpack.sh arm64 "$PWD/out/unpacked"; }
docker build -q --platform linux/arm64 --build-context files=out/unpacked -o out/bin guest
cat out/bin/missing
swiftc -O -o out/bin/docker vm.swift
codesign --force --sign - --entitlements vm.entitlements out/bin/docker
ls -l out/bin
