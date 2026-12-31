#!/bin/sh
# ./build.sh: makes library.dll, the libraries that it uses in links/, shapes.dll and classes.dll with their PDBs, exports.dll, stack.dll, emulate.dll, memory.dll, system.dll, files.dll, streams.dll, jumps.dll with the runtime/vcruntime140.dll that it can use, throws.dll, and the ones of start.cpp. It needs clang and lld-link of LLVM.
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
lld-link /dll /nodefaultlib /noentry /export:useAll /debug /pdbaltpath:'D:\build\shapes.pdb' /pdbsourcepath:/src /Brepro /out:shapes.dll /implib:shapes.lib /pdb:shapes.pdb shapes.obj
cd "$from"
clang --target=x86_64-windows-msvc -O1 -fno-exceptions -ffreestanding -c classes.cpp -o "$made/classes.obj"
cd "$made"
lld-link /dll /nodefaultlib /noentry /export:useAll /debug /pdbaltpath:classes.pdb /pdbsourcepath:/src /Brepro /out:classes.dll /pdb:classes.pdb classes.obj
# The PDBs have the paths of the command, and the one of the linker is of the person who runs this.
perl -pi -e 's{/[^\0]*/lld-link}{"x" x length $&}ge' shapes.pdb classes.pdb
cp shapes.dll shapes.pdb classes.dll classes.pdb "$from"
cd "$from"
clang --target=x86_64-windows-msvc -O2 -c exports.cpp -o "$made/exports.obj"
lld-link /dll /nodefaultlib /noentry /Brepro /out:exports.dll /implib:"$made/exports.lib" "$made/exports.obj"
# It never moves, so a number in the code can be an address.
clang --target=x86_64-windows-msvc -c stack.s -o "$made/stack.obj"
lld-link /dll /nodefaultlib /noentry /fixed /base:0x10000000 /largeaddressaware /Brepro '/export:?take@@YAXHHHHHPEBD_J@Z' /export:numbers /export:pushed \
  /export:paths /export:changed /export:cleared /export:halves /export:both /export:jumps /export:near \
  '/export:?draw@@YAXHHHHM@Z' /export:floats /out:stack.dll /implib:"$made/stack.lib" "$made/stack.obj"
printf 'LIBRARY ucrtbase.dll\nEXPORTS\n malloc\n free\n strcmp\n wcslen\n qsort\n rand\n printf\n vprintf\n _snprintf\n strcpy_s\n memmove_s\n _errno\n' > "$made/crt.def"
printf 'LIBRARY KERNEL32.dll\nEXPORTS\n GetProcessHeap\n HeapAlloc\n HeapFree\n HeapReAlloc\n VirtualAlloc\n CreateFileW\n GetLastError\n VirtualQuery\n' > "$made/system.def"
printf 'LIBRARY things.dll\nEXPORTS\n OpenThing\n' > "$made/things.def"
for each in crt system things; do llvm-dlltool -m i386:x86-64 -d "$made/$each.def" -l "$made/$each.lib"; done
clang --target=x86_64-windows-msvc -O1 -ffreestanding -fno-builtin -c emulate.c -o "$made/emulate.obj"
printf 'EXPORTS\n shim_alloc = KERNEL32.HeapAlloc\n' > "$made/shim.def"
echo 'int nothing;' > "$made/shim.c" && clang --target=x86_64-windows-msvc -c "$made/shim.c" -o "$made/shim.obj"
lld-link /dll /nodefaultlib /noentry /Brepro /def:"$made/shim.def" /out:links/shim.dll /implib:"$made/shim.lib" "$made/shim.obj"
cd "$made"
lld-link /dll /nodefaultlib /noentry /Brepro /out:"$from/emulate.dll" /implib:emulate.lib emulate.obj crt.lib system.lib things.lib shim.lib
# The same code with an entry that returns 1, one that returns 0, one that calls a function that nobody has, and one that needs the first DLL.
cd "$from"
printf 'LIBRARY ucrtbase.dll\nEXPORTS\n _initterm\n _initterm_e\n _initialize_onexit_table\n _configure_narrow_argv\n _initialize_narrow_environment\n rand_s\n' > "$made/crt.def"
printf 'LIBRARY msvcrt.dll\nEXPORTS\n _lock\n _unlock\n __dllonexit\n' > "$made/old.def"
printf 'LIBRARY KERNEL32.dll\nEXPORTS\n DisableThreadLibraryCalls\n InitializeSListHead\n IsProcessorFeaturePresent\n QueryPerformanceCounter\n RtlAddFunctionTable\n' > "$made/system.def"
printf 'LIBRARY start.dll\nEXPORTS\n by_other == by_constructor\n' > "$made/other.def"
for each in crt old system other; do llvm-dlltool -m i386:x86-64 -d "$made/$each.def" -l "$made/$each.lib"; done
for each in '' user; do clang --target=x86_64-windows-msvc -O1 -ffreestanding -fno-builtin ${each:+-DUSER} -c start.cpp -o "$made/start$each.obj"; done
cd "$made"
start() { lld-link /dll /nodefaultlib /entry:"$2" /Brepro /out:"$from/$1.dll" /implib:"$1.lib" "$3" crt.lib old.lib system.lib things.lib other.lib; }
start start start start.obj
start start_refused refuse start.obj
start start_unfinished need start.obj
start start_user start startuser.obj
cd "$from"
printf 'LIBRARY KERNEL32.dll\nEXPORTS\n GetLastError\n GetProcessHeap\n HeapAlloc\n VirtualAlloc\n VirtualFree\n VirtualProtect\n VirtualQuery\n' > "$made/system.def"
llvm-dlltool -m i386:x86-64 -d "$made/system.def" -l "$made/system.lib"
clang --target=x86_64-windows-msvc -O1 -ffreestanding -fno-builtin -c memory.c -o "$made/memory.obj"
printf 'LIBRARY KERNEL32.dll\nEXPORTS\n FlsAlloc\n FlsFree\n FlsGetValue\n FlsSetValue\n GetEnvironmentVariableW\n GetLastError\n GetModuleFileNameA\n GetModuleHandleA\n GetModuleHandleExW\n GetModuleHandleW\n GetProcAddress\n GetStdHandle\n GetStringTypeW\n InitOnceExecuteOnce\n LCMapStringW\n LoadLibraryA\n LoadLibraryExW\n MultiByteToWideChar\n TlsAlloc\n TlsFree\n TlsGetValue\n TlsSetValue\n WideCharToMultiByte\n WriteFile\n' > "$made/system2.def"
llvm-dlltool -m i386:x86-64 -d "$made/system2.def" -l "$made/system2.lib"
clang --target=x86_64-windows-msvc -O1 -ffreestanding -fno-builtin -c system.c -o "$made/ofsystem.obj"
lld-link /dll /nodefaultlib /noentry /Brepro /out:system.dll /implib:"$made/ofsystem.lib" "$made/ofsystem.obj" "$made/system2.lib" "$made/log.lib"
lld-link /dll /nodefaultlib /noentry /Brepro /section:.made,RWE /out:memory.dll /implib:"$made/memory.lib" "$made/memory.obj" "$made/system.lib"
printf 'LIBRARY KERNEL32.dll\nEXPORTS\n CloseHandle\n CreateFileMappingW\n CreateFileW\n DeleteFileW\n DuplicateHandle\n FlushFileBuffers\n GetCurrentDirectoryA\n GetCurrentProcess\n GetFileAttributesExW\n GetFileAttributesW\n GetFileInformationByHandle\n GetFileInformationByHandleEx\n GetFileSize\n GetFileType\n GetFullPathNameA\n GetFullPathNameW\n GetLastError\n GetStdHandle\n GetTempPathW\n LockFileEx\n MapViewOfFile\n MoveFileExW\n ReadFile\n SetEndOfFile\n SetFilePointer\n SetFilePointerEx\n SetLastError\n UnlockFileEx\n UnmapViewOfFile\n VirtualProtect\n VirtualQuery\n WriteFile\n' > "$made/files.def"
printf 'LIBRARY ucrtbase.dll\nEXPORTS\n _access\n _chsize_s\n _close\n _dup\n _dup2\n _eof\n _errno\n _fdopen\n _filelength\n _fileno\n _fsopen\n _fstat32\n _fstat32i64\n _fstat64\n _fstat64i32\n _ftelli64\n _get_osfhandle\n _gmtime64\n _gmtime64_s\n _isatty\n _lseek\n _open\n _open_osfhandle\n _read\n _setmode\n _sopen_s\n _stat64\n _tell\n _wfopen\n _write\n _wstat64i32\n clearerr\n fclose\n feof\n ferror\n fflush\n fgetc\n fgetpos\n fgets\n fopen\n fopen_s\n fprintf\n fputc\n fputs\n fread\n free\n freopen\n fseek\n fsetpos\n ftell\n fwrite\n localeconv\n malloc\n printf\n remove\n rename\n rewind\n setvbuf\n ungetc\n wcstombs\n' > "$made/streams.def"
printf 'LIBRARY msvcrt.dll\nEXPORTS\n __iob_func\n' > "$made/old.def"
for each in files streams old; do llvm-dlltool -m i386:x86-64 -d "$made/$each.def" -l "$made/$each-imports.lib"; done
for each in files streams; do
	clang --target=x86_64-windows-msvc -O1 -ffreestanding -fno-builtin -c $each.c -o "$made/$each.obj"
	lld-link /dll /nodefaultlib /noentry /Brepro /out:$each.dll /implib:"$made/$each.lib" "$made/$each.obj" "$made/files-imports.lib" "$made/streams-imports.lib" "$made/old-imports.lib"
done
printf 'LIBRARY ucrtbase.dll\nEXPORTS\n free\n malloc\n memcpy\n' > "$made/jumps.def"
printf 'LIBRARY VCRUNTIME140.dll\nEXPORTS\n __intrinsic_setjmp\n longjmp\n' > "$made/runtime.def"
mkdir -p runtime
clang --target=x86_64-windows-msvc -O1 -ffreestanding -fno-builtin -c runtime.c -o "$made/runtime.obj"
lld-link /dll /nodefaultlib /noentry /Brepro /def:"$made/runtime.def" /out:runtime/vcruntime140.dll /implib:"$made/unused.lib" "$made/runtime.obj"
printf 'LIBRARY msvcrt.dll\nEXPORTS\n _setjmp\n' > "$made/old.def"
for each in jumps runtime old; do llvm-dlltool -m i386:x86-64 -d "$made/$each.def" -l "$made/$each-imports.lib"; done
clang --target=x86_64-windows-msvc -O1 -ffreestanding -fno-builtin -c jumps.c -o "$made/jumps.obj"
lld-link /dll /nodefaultlib /noentry /Brepro /out:jumps.dll /implib:"$made/jumps.lib" "$made/jumps.obj" "$made/jumps-imports.lib" "$made/runtime-imports.lib" "$made/old-imports.lib"
printf 'LIBRARY other.dll\nEXPORTS\n risky\n finish\n' > "$made/other.def"
printf 'LIBRARY libstdc++-6.dll\nEXPORTS\n __gxx_personality_seh0\n __cxa_begin_catch\n __cxa_end_catch\n _Unwind_Resume\n _ZSt9terminatev\n' > "$made/libstdc.def"
for each in other libstdc; do llvm-dlltool -m i386:x86-64 -d "$made/$each.def" -l "$made/$each.lib"; done
clang --target=x86_64-windows-gnu -O1 -ffreestanding -c throws.cpp -o "$made/throws.obj"
lld-link /dll /nodefaultlib /noentry /Brepro /out:throws.dll /implib:"$made/throws.lib" "$made/throws.obj" "$made/other.lib" "$made/libstdc.lib"
rm -r "$made"
