#!/bin/sh
# Tries a package as a new user has it: no Bun, no Rust, through a link, in a folder with files that nobody trusts.
# try.sh <package.tar.gz> <a library for x86-64> <a program for Linux x86-64 that ends with the code of its argument>. Linux needs bubblewrap for it, and a Mac with Intel does not run it.
set -eu
package=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
program=$(cd "$(dirname "$2")" && pwd)/$(basename "$2")
runs=$(cd "$(dirname "$3")" && pwd)/$(basename "$3")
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
# Nothing answers at this DOCKER_HOST, so `gander run` has to work with bubblewrap or its virtual machine.
run() { env -i DOCKER_HOST=unix:///nowhere HOME="$place/home" PATH="$place/bin:/usr/bin:/bin" TERM=xterm-256color gander "$@"; }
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
machine=$place/gander/src/debugger/qemu/machine/built/gander-machine
case $(uname -s)-$(uname -m) in
  Darwin-x86_64) ;;
  # A runner of CI is a virtual machine too, and most of those cannot start another one.
  Darwin-*) if why=$("$machine" check 2>&1); then has "writes in /tmp 1, in its folder 0, in /usr 0" run "$runs" -- 22; else echo "NOT TRIED: gander run, because $why"; fi ;;
  *) has "writes in /tmp 1, in its folder 0, in /usr 0" run "$runs" -- 22 ;;
esac
has "# gander" skill
