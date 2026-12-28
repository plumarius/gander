#!/bin/sh
# Runs in the container: builds the cases and writes what each one prints on a real Linux. usage: sh build.sh <folder of the cases> <folder for the result>
set -eu
cd "$1"
out=$2
find . -name '*.c' ! -name main.c | sed 's|^\./||' | xargs -P 8 -I{} gcc -w -std=gnu17 -O1 -fno-builtin -fno-stack-protector -c {} -o "$out/{}.o"
nm "$out"/*.o | sed -n 's/.* T test_\(.*\)/ONE(\1)/p' >"$out/names.h"
gcc -w -std=gnu17 -O1 -I"$out" main.c "$out"/*.o -o "$out/cases" -lm
rm "$out"/*.o
cd "$out"
mkdir -p real
sed 's/ONE(\(.*\))/\1/' names.h >names
# Some functions print the name of the program, and `emulate` says "program".
ln -sf cases program
while read -r name; do env -i PATH=".:$PATH" timeout 10 program "$name" >"real/$name" 2>&1 || echo "exit $?" >>"real/$name"; done <names
