#!/bin/sh
# Builds libc.so: musl without its start, its malloc, and what ends a program, which gander does itself.
# It needs zig 0.17, curl and make. usage: sh build.sh [folder for the work]
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=${1:-$(mktemp -d)}
version=1.2.5
hash=a9a118bbe84d8764da0ea0d28b3ab3fae8477fc7e4085d90102b8596fc7c75e4

mkdir -p "$work"
cd "$work"
[ -f musl.tar.gz ] || curl -sSfL -o musl.tar.gz "https://musl.libc.org/releases/musl-$version.tar.gz"
echo "$hash  musl.tar.gz" | shasum -a 256 -c - >/dev/null
[ -d "musl-$version" ] || tar xzf musl.tar.gz
cd "musl-$version"
mkdir -p src/gander
cp "$here/gander.c" "$here/glibc.c" src/gander/
# Linux gives each process code that reads the clock. There is none here, so the clock is a system call.
grep -v VDSO_ arch/x86_64/syscall_arch.h >syscall_arch.h && mv syscall_arch.h arch/x86_64/
# There are no files, so the time zone is the one that a computer without /etc/localtime has.
# And strftime prints any name that a time has for its zone, as glibc does.
sed -e 's|s = "/etc/localtime"|s = __utc|' -e '/if (p != __utc/{N;s/.*/	if (!p)/;}' src/time/__tz.c >tz.c && mv tz.c src/time/__tz.c
[ -f config.mak ] || CC="zig cc -target x86_64-linux-musl" AR="zig ar" RANLIB="zig ranlib" ./configure --target=x86_64-linux-musl --disable-static --disable-wrapper >/dev/null

# shellcheck disable=SC2016 # a variable of make
printf 'include Makefile\nobjects: $(LOBJS)\n' >gander.mak
make -f gander.mak -j8 objects >make.log 2>&1 || { grep -m 5 error: make.log; exit 1; }
# The program that is emulated has no more processes or libraries, so what loads them is out too.
kept=$(find obj/src -name '*.lo' | sort | grep -v -E '^obj/src/(malloc/.*|internal/libc|stdio/stdout|exit/(abort|exit|_Exit|assert|quick_exit)|env/(__libc_start_main|__stack_chk_fail)|ldso/.*)\.lo$')
# lld alone, because `zig cc` adds functions of its own and hides the ones of musl with the same names.
# shellcheck disable=SC2086 # one word for each object
zig ld.lld -shared --gc-sections --hash-style=gnu -s -z noexecstack --unresolved-symbols=ignore-all -soname gander-libc -o "$here/libc.so" $kept
