#!/bin/sh
# ./build.sh: makes library.dll. It needs clang and lld-link of LLVM.
set -e
cd "$(dirname "$0")"
made=$(mktemp -d)
printf 'LIBRARY log.dll\nEXPORTS\n open_log\n write_log @7 NONAME\n' > "$made/log.def"
printf 'LIBRARY late.dll\nEXPORTS\n late\n' > "$made/late.def"
printf 'LIBRARY KERNEL32.dll\nEXPORTS\n ExitProcess\n' > "$made/kernel32.def"
for each in log late kernel32; do llvm-dlltool -m i386:x86-64 -d "$made/$each.def" -l "$made/$each.lib"; done
clang --target=x86_64-windows-msvc -O2 -ffreestanding -fasynchronous-unwind-tables -Xclang -cfguard -c library.c -o "$made/library.obj"
clang --target=x86_64-windows-msvc -c frames.s -o "$made/frames.obj"
lld-link /dll /nodefaultlib /entry:start /def:library.def /guard:cf /delayload:late.dll /debug /pdbaltpath:library.pdb /Brepro \
  /out:library.dll /implib:"$made/library.lib" /pdb:"$made/library.pdb" "$made"/*.obj "$made"/log.lib "$made"/late.lib "$made"/kernel32.lib
rm -r "$made"
