#!/bin/sh
# Builds a program and its libraries on Linux, and keeps what the real one prints:
#   docker run --rm --platform linux/amd64 -v "$PWD:/w" -w /w gcc:13 sh build.sh
set -eu
cd "$(dirname "$0")"
gcc -g -O1 -fPIC -shared -Wl,-soname,libbase.so.1 base.c -o libbase.so.1
gcc -g -O1 -fPIC -shared -Wl,-soname,libshapes.so shapes.c ./libbase.so.1 -o libshapes.so
# At a fixed address, the program copies the variables of its libraries.
gcc -g -O1 -fno-pie -no-pie -Wl,--export-dynamic app.c ./libshapes.so ./libbase.so.1 -Wl,-rpath,'$ORIGIN' -o app
./app >app.txt
# The code that finds the `catch` is inside. In "throws-static" the libc is too.
g++ -O1 -static-libstdc++ -static-libgcc throws.cpp -o throws
g++ -O1 -static throws.cpp -o throws-static
# The libunwind of LLVM is inside of this one, and it looks for functions with dlsym. gcc:13 has no zig, so it was built apart, with zig 0.17.1:
#   zig c++ -target x86_64-linux-gnu -O1 -s -rdynamic throws.cpp -o throws-llvm
# With the libc of the system, and with its own.
gcc -O1 libc.c -o libc
gcc -O1 -static libc.c -o libc-static
./libc >libc.txt
gcc -O1 -fPIC -shared -Wl,-soname,libutil.so util.c -o libutil.so
gcc -O1 -fPIC -shared -Wl,-soname,librules.so rules.c ./libutil.so -o librules.so
gcc -O1 shares.c ./librules.so ./libutil.so -Wl,-rpath,'$ORIGIN' -o shares
./shares >shares.txt
gcc -O1 -w -fno-builtin same.c -lm -o same
./same >same.txt
gcc -O1 -fPIC -shared -fno-builtin -Wl,-soname,libmemory.so memory.c -o libmemory.so
gcc -O1 -w large.c -o large
./large >large.txt
# One library has old versions of its functions, and the other only the older table of names. At a fixed address, the program has an address of its own for some functions.
gcc -O1 -fPIC -shared -nostdlib -Wl,-soname,libsecond.so -Wl,--hash-style=sysv finds_second.c -o libsecond.so
gcc -O1 -fPIC -shared -Wl,-soname,libfirst.so -Wl,--version-script=finds.map -Wl,--no-as-needed finds_first.c ./libsecond.so -Wl,-rpath,'$ORIGIN' -o libfirst.so
gcc -O1 -w -fno-pie -no-pie -Wl,--export-dynamic -Wl,--no-as-needed finds.c ./libfirst.so -Wl,-rpath,'$ORIGIN' -Wl,-rpath-link,. -o finds
./finds >finds.txt
# A library without a name inside, so the program needs it by its path.
gcc -O1 -fPIC -shared -nostdlib paths_library.c -o libpaths.so
gcc -O1 paths.c ./libpaths.so -o paths
./paths
# What the program sees of its files, in a folder with one.
gcc -g -O1 -w files.c -o files
gcc -O1 -w -static files.c -o files-static
here=$PWD
folder=$(mktemp -d)
cp notes.txt "$folder"
(cd "$folder" && "$here/files" >"$here/files.txt")
