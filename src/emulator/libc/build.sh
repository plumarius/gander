#!/bin/sh
# Builds libc.so: musl without its start, its malloc, and what ends a program, which gander does itself. It has the functions of Windows too.
# And libc-glibc.so, for the programs of glibc: the same, with the functions of the folder glibc instead of the ones of musl.
# It needs zig 0.17, curl, make and nm. usage: sh build.sh [folder for the work]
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
rm -rf src/gander src/glibc
mkdir -p src/gander src/glibc
cp "$here"/*.[ch] src/gander/
cp "$here"/glibc/*.[ch] src/stdio/vfprintf.c src/locale/*.h src/regex/*.h src/glibc/
patch -s src/glibc/vfprintf.c "$here/glibc/vfprintf.patch"
# For glibc, a letter that the other set does not have is an error, "0x" is a number for scanf, and a pattern can meet bytes that are no letters.
sed "s/subst: x++, c='\*';/subst: goto ilseq;/" src/locale/iconv.c >src/glibc/iconv.c
for name in regcomp regexec; do
	{ echo '#include <stdlib.h>'; echo 'int __real_mbtowc(wchar_t *, const char *, size_t);'; sed 's/ mbtowc(/ __real_mbtowc(/' "src/regex/$name.c"; } >"src/glibc/$name.c"
done
sed '/^				else shlim(f, 0);$/d' src/internal/intscan.c >src/glibc/intscan.c
# Linux gives each process code that reads the clock. There is none here, so the clock is a system call.
grep -v VDSO_ arch/x86_64/syscall_arch.h >syscall_arch.h && mv syscall_arch.h arch/x86_64/
# The program has only the files of the user, so the time zone is the one that a computer without /etc/localtime has.
# And strftime prints any name that a time has for its zone, as glibc does.
sed -e 's|s = "/etc/localtime"|s = __utc|' -e '/if (p != __utc/{N;s/.*/	if (!p)/;}' -e "s/^	if (!\*s) s = __utc;/	if (!*s || !strcmp(s, \":UTC\")) s = __utc;/" src/time/__tz.c >tz.c && mv tz.c src/time/__tz.c
# With a buffer that no setjmp filled, the program stops at its call to longjmp, and not at an address that is no code. gander finds the last jump by its name, to stop after it.
# shellcheck disable=SC2016 # a number of the assembler, and no variable
sed 's/^longjmp:.*$/longjmp: cmpq $0,56(%rdi); jne 1f; call gander_unknown@PLT; 1:/
	s/^.*jmp \*56(%rdi).*$/.global gander_jump; .type gander_jump,@function; gander_jump: jmp *56(%rdi)/' src/setjmp/x86_64/longjmp.s >longjmp.s && mv longjmp.s src/setjmp/x86_64/
[ -f config.mak ] || CC="zig cc -target x86_64-linux-musl" AR="zig ar" RANLIB="zig ranlib" ./configure --target=x86_64-linux-musl --disable-static --disable-wrapper >/dev/null

# shellcheck disable=SC2016 # a variable of make
printf 'include Makefile\nobjects: $(LOBJS)\n' >gander.mak
make -f gander.mak -j8 objects >make.log 2>&1 || { grep -m 5 error: make.log; exit 1; }
# The program that is emulated has no more processes or libraries, so what loads them is out too.
kept=$(find obj/src -name '*.lo' | sort | grep -v -E '^obj/src/(glibc/.*|malloc/.*|internal/libc|stdio/stdout|exit/(abort|exit|_Exit|assert|quick_exit)|env/(__libc_start_main|__stack_chk_fail)|ldso/.*)\.lo$')
# lld alone, because `zig cc` adds functions of its own and hides the ones of musl with the same names.
link() { out=$1; shift; zig ld.lld -shared --gc-sections --hash-style=gnu -s -z noexecstack --unresolved-symbols=ignore-all -soname gander-libc -o "$here/$out" "$@"; }
# shellcheck disable=SC2086 # one word for each object
link libc.so $kept

# The functions of musl call `glibc_strerror` when they say `strerror`, and that one can call the one of musl as `__real_strerror`. Those of <math.h> are apart: see maths.c.
names_of() { nm "$@" | sed -n 's/.* T glibc_//p' | sort -u; }
# shellcheck disable=SC2046 # one word for each object
instead=$(names_of $(find obj/src/glibc -name '*.lo' ! -name maths.lo) | sed 's/.*/--defsym=__wrap_&=glibc_& --wrap=&/')
# Nobody outside sees the ones of musl, or the linker of gander would give `glibc_strerror` to the call that wants them.
{ echo '{ global: *; local:'; names_of obj/src/glibc/*.lo | sed 's/$/;/'; echo '};'; } >hidden.map
others=$(echo "$kept" | grep -v -E '^obj/src/(gander/windows.*|stdio/vfprintf|locale/iconv|internal/intscan|regex/reg(comp|exec))\.lo$')
# shellcheck disable=SC2086
link libc-glibc.so --undefined-version --version-script=hidden.map $instead $others obj/src/glibc/*.lo
