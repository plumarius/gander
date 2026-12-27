#!/bin/sh
# The command gander. Bun must not read the settings of the current folder, which can have files that nobody trusts:
# bunfig.toml and tsconfig.json can run code. Only this can name the tsconfig.json of gander, and a first line `#!` cannot.
set -eu
self=$0
while [ -L "$self" ]; do
  target=$(readlink "$self")
  case $target in
    /*) self=$target ;;
    *) self=$(dirname "$self")/$target ;;
  esac
done
root=$(CDPATH='' cd "$(dirname "$self")/../.." && pwd -P)
bun=$root/bun # a package of gander has its own
[ -x "$bun" ] || bun=bun
exec "$bun" --config=/dev/null --no-env-file --no-install --tsconfig-override="$root/tsconfig.json" "$root/src/app/main.ts" "$@"
