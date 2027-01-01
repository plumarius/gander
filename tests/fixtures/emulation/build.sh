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
# What the program sees of its files, in a folder with one.
gcc -g -O1 -w files.c -o files
gcc -O1 -w -static files.c -o files-static
here=$PWD
folder=$(mktemp -d)
cp notes.txt "$folder"
(cd "$folder" && "$here/files" >"$here/files.txt")
