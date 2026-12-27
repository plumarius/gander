#!/bin/sh
# Tries a package as a new user has it: no Bun, no Rust, through a link, in a folder with files that nobody trusts.
# try.sh <package.tar.gz> <a program for x86-64>
set -eu
package=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
program=$(cd "$(dirname "$2")" && pwd)/$(basename "$2")
place=$(mktemp -d)
trap 'rm -rf "$place"' EXIT
mkdir "$place/bin" "$place/home" "$place/work"
tar -xzf "$package" -C "$place"
ln -s ../gander/gander "$place/bin/gander"
cd "$place/work"
echo 'preload = ["./bad.ts"]' > bunfig.toml
echo 'console.log("the folder ran code")' > bad.ts
echo 'GANDER_EMULATOR=/nothing' > .env
echo "{\"compilerOptions\":{\"jsxImportSource\":\"$place/work\"}}" > tsconfig.json
run() { env -i HOME="$place/home" PATH="$place/bin:/usr/bin:/bin" TERM=xterm-256color gander "$@"; }
has() { # has <text> <arguments of gander>
  text=$1; shift
  answer=$(run "$@" 2>&1) || { echo "gander $* failed: $answer"; exit 1; }
  case $answer in *"the folder ran code"*) echo "gander $*: the current folder ran code"; exit 1 ;; esac
  case $answer in *"$text"*) echo "ok: gander $*" ;; *) echo "gander $*: there is no $text in: $answer"; exit 1 ;; esac
}
has "gander <file>" help
has total functions "$program"
has imul code "$program" shapes::Square::area
has 25 emulate "$program" shapes::Square::area '{u32:5}'
has runs fuzz "$program" shapes::Square::area input --seconds 2
has "# gander" skill
