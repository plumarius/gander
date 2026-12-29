/* The kernel, from the headers for drivers of MinGW-w64. */
#include <ntifs.h>
#include <wdm.h>

/* What the kernel exports, and those headers have as a macro or not at all. */
#undef PsGetCurrentProcess
PEPROCESS PsGetCurrentProcess(void);
PPEB PsGetProcessPeb(PEPROCESS Process);
PVOID PsGetProcessWow64Process(PEPROCESS Process);
PVOID PsGetCurrentProcessWow64Process(void);
PVOID PsGetCurrentProcessWin32Process(void);
PVOID PsGetProcessWin32Process(PEPROCESS Process);
PVOID PsGetCurrentThreadWin32Thread(void);
PVOID PsGetThreadWin32Thread(PETHREAD Thread);
ULONG PsGetCurrentProcessSessionId(void);
ULONG PsGetProcessSessionId(PEPROCESS Process);
ULONG PsGetProcessSessionIdEx(PEPROCESS Process);
