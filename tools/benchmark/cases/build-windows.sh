#!/bin/sh
# Builds the cases for Windows, and the same programs for Linux to check the answers. It needs zig, and LLVM_PDBUTIL=<llvm-pdbutil>, on any computer:
# sh build-windows.sh <seed> <folder with sqlite-amalgamation-3460000 and sqlite-amalgamation-3460100> <output folder>
set -eu
seed=$1 sources=$(cd "$2" && pwd) out=$3
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$out/checks" "$out/ledger-windows" "$out/update-windows" && out=$(cd "$out" && pwd)
work=$(mktemp -d)
windows="-target x86_64-windows-gnu -O2" linux="-target x86_64-linux-musl -static -O2"

# ledger-windows: the case ledger, with another seed and so with other formats.
for version in 1 2; do
  name=$([ $version = 1 ] && echo old || echo new)
  options="-std=c++17 -DSEED=${seed}u -DFORMAT=$version $here/ledger/ledger.cpp"
  zig c++ $windows -s -o "$work/$name.exe" $options
  cp "$work/$name.exe" "$out/ledger-windows/"
  zig c++ $linux -s -o "$out/checks/ledger-windows-$name" $options
done
printf '%s\t%s\t%s\t%s\t%s\n' 2026-12-01 250000 work salary 1 2026-12-02 -80000 rent december 1 2026-12-03 -1250 food 'bread and milk' 1 \
  2026-12-03 -420 food bread 0 2026-12-05 -3300 trips 'train to the city' 1 2026-12-07 -990 food 'bread and butter' 0 2026-12-24 -5600 gifts '' 0 > "$out/checks/ledger-windows.lines"

# update-windows: the real changes from 3.46.0 to 3.46.1, and one more: in the old one, instr() of a text that is not there gives a place and not 0.
cp -r "$sources/sqlite-amalgamation-3460000" "$work/old" && cp -r "$sources/sqlite-amalgamation-3460100" "$work/new"
python3 - "$work/old/sqlite3.c" <<'P'
import sys
text, old = open(sys.argv[1]).read(), "    while( nNeedle<=nHaystack\n"
assert text.count(old) == 1
open(sys.argv[1], "w").write(text.replace(old, "    while( nNeedle<nHaystack\n"))
P
for name in old new; do
  (cd "$work/$name" && zig cc $windows -shared "-DSQLITE_API=__declspec(dllexport)" -o db.dll sqlite3.c && cp db.dll "$out/update-windows/$name.dll" &&
    python3 "$here/pdb-names.py" "$LLVM_PDBUTIL" db.pdb db.dll > "$out/checks/update-windows-$name.names") &
  (cd "$work/$name" && zig cc $linux -DSQLITE_OMIT_LOAD_EXTENSION -o "$out/checks/update-windows-$name" shell.c sqlite3.c) &
done
wait
# The old one without the mistake: what only the update changes is not an answer.
(cd "$sources/sqlite-amalgamation-3460000" && zig cc $linux -DSQLITE_OMIT_LOAD_EXTENSION -o "$out/checks/update-windows-right" shell.c sqlite3.c)
for name in old new; do grep -q ' instrFunc$' "$out/checks/update-windows-$name.names" && test -s "$out/checks/update-windows-$name"; done
rm -rf "$work"
echo "Now, on x86-64 Linux: sh finish-windows.sh $out"
