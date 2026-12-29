#!/bin/sh
# Builds the program of docs/example/stb-gif.md in the current folder: frames-2.28 has the bug, and frames-2.34 does not.
# It needs curl and zig, and works on Linux and macOS.
set -eu
here=$(cd "$(dirname "$0")" && pwd)

# Linux has sha256sum, and macOS has shasum.
if command -v sha256sum > /dev/null; then sum=sha256sum; else sum="shasum -a 256"; fi

build() { # version, commit of stb, SHA-256 of stb_image.h
  mkdir -p "stb-$1"
  curl -fsSL "https://raw.githubusercontent.com/nothings/stb/$2/stb_image.h" -o "stb-$1/stb_image.h"
  echo "$3  stb-$1/stb_image.h" | $sum -c - >&2
  # -s takes out the names, and -rdynamic keeps the public ones, as in a library.
  zig cc -target x86_64-linux-gnu.2.31 -O2 -s -rdynamic -fno-sanitize=undefined -I"stb-$1" "$here/frames.c" -o "frames-$1"
}

build 2.28 5736b15f7ea0ffb08dd38af21067c314d6a3aae9 38e08c1c5ab8869ae8d605ddaefa85ad3fea24a2964fd63a099c0c0f79c70bcc
build 2.34 1da9ade1e66195252114f5da497f244704a6c58d dfc2aadda6295f67f677587773f25e5bf8c8ad427ed0db7c518525c91e72e020

# A good GIF to start from: two frames of 4 x 4.
{
  printf 'GIF89a\004\000\004\000\221\000\000\000\000\000\377\000\000\000\377\000\377\377\377'
  printf '!\371\004\001\005\000\002\000,\000\000\000\000\004\000\004\000\000\002\nD\250\021\241F\204\032\021j\005\000'
  printf '!\371\004\011\005\000\002\000,\000\000\000\000\004\000\004\000\000\002\nD\250\021\241F\204\032\021j\005\000;'
} > good.gif
