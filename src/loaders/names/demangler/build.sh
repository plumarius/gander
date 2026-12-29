#!/bin/sh
# Builds demangler.wasm. It needs Emscripten: sh build.sh <source of LLVM 21.1.8>
# These folders of it are enough: llvm/lib/Demangle, llvm/include/llvm/Demangle and llvm/include/llvm-c.
set -eu
source=$1/llvm
here=$(cd "$(dirname "$0")" && pwd)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
mkdir -p "$out/llvm/Config"
: > "$out/llvm/Config/llvm-config.h" # the build of LLVM makes this file, and the demangler needs nothing of it
em++ -O3 -std=c++17 -fno-exceptions -fno-rtti -I"$out" -I"$source/include" \
  "$here/demangle.cpp" "$source/lib/Demangle/ItaniumDemangle.cpp" "$source/lib/Demangle/RustDemangle.cpp" \
  "$source/lib/Demangle/MicrosoftDemangle.cpp" "$source/lib/Demangle/MicrosoftDemangleNodes.cpp" \
  -o "$here/demangler.wasm" --no-entry -sSTANDALONE_WASM -sALLOW_MEMORY_GROWTH -sMAXIMUM_MEMORY=128MB -sSTACK_SIZE=1MB \
  -sEXPORTED_FUNCTIONS=_read_names,_read_prototypes,_read_signatures,_answer_size,_malloc,_free
cp "$source/LICENSE.TXT" "$here/LICENSE.TXT"
