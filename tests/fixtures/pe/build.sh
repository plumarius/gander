#!/bin/sh
# ./build.sh: makes library.dll, the libraries that it uses in links/, and shapes.dll with its PDB. It needs clang and lld-link of LLVM.
set -e
cd "$(dirname "$0")"
made=$(mktemp -d)
printf 'LIBRARY log.dll\nEXPORTS\n open_log\n write_log @7 NONAME\n' > "$made/log.def"
printf 'LIBRARY late.dll\nEXPORTS\n late\n' > "$made/late.def"
printf 'LIBRARY KERNEL32.dll\nEXPORTS\n ExitProcess\n' > "$made/kernel32.def"
for each in log late kernel32; do llvm-dlltool -m i386:x86-64 -d "$made/$each.def" -l "$made/$each.lib"; done
clang --target=x86_64-windows-msvc -O2 -ffreestanding -fasynchronous-unwind-tables -Xclang -cfguard -c library.c -o "$made/library.obj"
for each in frames microsoft; do clang --target=x86_64-windows-msvc -c $each.s -o "$made/$each.obj"; done
# The build ID comes from the PDB, which has the paths of the object files.
from=$PWD
cd "$made"
lld-link /dll /nodefaultlib /entry:start /def:"$from/library.def" /guard:cf /delayload:late.dll /debug /pdbaltpath:library.pdb /pdbsourcepath:/src /Brepro \
  /out:"$from/library.dll" /implib:library.lib /pdb:library.pdb frames.obj library.obj microsoft.obj log.lib late.lib kernel32.lib
cd "$from"
# The file has another case than the name in library.dll, and another name inside. One export is in a third library, and the other has a number and a name.
echo '__declspec(dllexport) int open_it(const char *name) { return name[0]; }' > "$made/store.c"
echo 'int write_log(int log, long long value) { return log + (int)value; }' > "$made/log.c"
printf 'EXPORTS\n open_log = store.open_it\n write_log @7\n' > "$made/links.def"
for each in store log; do clang --target=x86_64-windows-msvc -O2 -c "$made/$each.c" -o "$made/links-$each.o"; done
lld-link /dll /nodefaultlib /noentry /Brepro /out:links/store.dll /implib:"$made/store.lib" "$made/links-store.o"
lld-link /dll /nodefaultlib /noentry /Brepro /def:"$made/links.def" /out:"$made/log_release.dll" /implib:"$made/links.lib" "$made/links-log.o"
cp "$made/log_release.dll" links/Log.dll
clang --target=x86_64-windows-msvc -O2 -fno-exceptions -fno-rtti -ffreestanding -c shapes.cpp -o "$made/shapes.obj"
cd "$made"
lld-link /dll /nodefaultlib /noentry /export:useAll /debug /pdbaltpath:'D:\build\shapes.pdb' /pdbsourcepath:/src /Brepro /out:"$from/shapes.dll" /implib:shapes.lib /pdb:"$from/shapes.pdb" shapes.obj
rm -r "$made"
