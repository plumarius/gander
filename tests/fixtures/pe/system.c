/* Functions that look for libraries and other functions while they run, and what the start of a C library asks the system. */
typedef unsigned long long word;
typedef unsigned short wide;
typedef int function(word, word);
#define IMPORT __declspec(dllimport)
#define EXPORT __declspec(dllexport)
IMPORT void *GetModuleHandleA(const char *name);
IMPORT void *GetModuleHandleW(const wide *name);
IMPORT int GetModuleHandleExW(unsigned flags, const void *name, void **to);
IMPORT void *LoadLibraryA(const char *name);
IMPORT void *LoadLibraryExW(const wide *name, void *file, unsigned flags);
IMPORT function *GetProcAddress(void *library, const char *name);
IMPORT unsigned GetModuleFileNameA(void *library, char *to, unsigned room);
IMPORT unsigned GetModuleFileNameW(void *library, wide *to, unsigned room);
IMPORT unsigned GetLastError(void);
IMPORT unsigned TlsAlloc(void);
IMPORT int TlsSetValue(unsigned at, void *value);
IMPORT void *TlsGetValue(unsigned at);
IMPORT int TlsFree(unsigned at);
IMPORT unsigned FlsAlloc(void (*end)(void *));
IMPORT int FlsSetValue(unsigned at, void *value);
IMPORT void *FlsGetValue(unsigned at);
IMPORT int FlsFree(unsigned at);
IMPORT unsigned GetEnvironmentVariableW(const wide *name, wide *to, unsigned room);
IMPORT int InitOnceExecuteOnce(void **once, int (*function)(void **, void *, void **), void *argument, void **result);
IMPORT void *GetStdHandle(unsigned which);
IMPORT int WriteFile(void *file, const void *from, unsigned size, unsigned *written, void *later);
IMPORT int MultiByteToWideChar(unsigned page, unsigned flags, const char *from, int size, wide *to, int room);
IMPORT int WideCharToMultiByte(unsigned page, unsigned flags, const wide *from, int size, char *to, int room, const char *other, int *used);
IMPORT int GetStringTypeW(unsigned what, const wide *from, int size, unsigned short *to);
IMPORT int LCMapStringW(unsigned language, unsigned flags, const wide *from, int size, wide *to, int room);
IMPORT int open_log(const char *name);
extern char __ImageBase;

EXPORT int answer(void) { return 42; }

/* One bit for each thing that is as in the manual. */
EXPORT int libraries(void) {
  void *own = 0, *system = GetModuleHandleA("kernel32"), *nobody = GetModuleHandleA("nobody.dll");
  int error = GetLastError();
  GetModuleHandleExW(6, (void *)libraries, &own);
  return (GetModuleHandleW(0) == &__ImageBase) | (own == &__ImageBase) << 1 | (system && system == GetModuleHandleW(L"C:\\Windows\\System32\\KERNEL32.DLL")) << 2
    | (!nobody && error == 126) << 3 | (GetModuleHandleA("LOG.dll") != 0) << 4 | (LoadLibraryExW(L"api-ms-win-core-synch-l1-2-0", 0, 0x800) == system) << 5
    | (!GetModuleHandleA("user32.dll") && LoadLibraryA("user32.dll") && GetModuleHandleA("user32.dll")) << 6;
}
/* Its own function, one of a library through another one, one by its number, one of the system, and none. */
EXPORT int functions(void) {
  void *log = GetModuleHandleA("log.dll"), *system = GetModuleHandleA("kernel32.dll");
  function *own = GetProcAddress(&__ImageBase, "answer"), *through = GetProcAddress(log, "open_log"), *numbered = GetProcAddress(log, (char *)7);
  function *last_error = GetProcAddress(system, "GetLastError"), *none = GetProcAddress(log, "nothing");
  int error = last_error(0, 0);
  return (own(0, 0) == 42) | (through((word)"a", 0) == 'a') << 1 | (numbered(1, 2) == 3) << 2 | (!none && error == 127) << 3 | (GetProcAddress(system, "wine_get_version") == 0) << 4;
}
EXPORT int use_new_function(void) {
  function *found = GetProcAddress(GetModuleHandleA("kernel32.dll"), "SetNewThing"), *other = GetProcAddress(GetModuleHandleA("kernel32.dll"), "SetOtherThing");
  return found && other && found != other ? found(1, 2) + 1 : 0;
}
EXPORT char *load_unknown(void) { return (char *)LoadLibraryA("nobody.dll") + 1; }
EXPORT int use_library(void) { return open_log("b"); }

static int ended;
static void end(void *value) { ended = (int)(word)value; }
EXPORT int thread_variables(void) {
  unsigned first = TlsAlloc(), second = TlsAlloc(), fiber = FlsAlloc(end);
  int was_empty = !TlsGetValue(first) && !FlsGetValue(fiber);
  TlsSetValue(first, (void *)1), TlsSetValue(second, (void *)2), FlsSetValue(fiber, (void *)3);
  int result = was_empty * 1000 + (int)(word)TlsGetValue(first) * 100 + (int)(word)TlsGetValue(second) * 10 + (int)(word)FlsGetValue(fiber);
  FlsFree(fiber), TlsFree(first);
  return result * 100 + ended * 10 + (TlsAlloc() == first && !TlsGetValue(first));
}
static int count;
static int prepare(void **once, void *argument, void **result) { *result = (void *)((word)argument * 4); return ++count > 1; }
EXPORT int only_once(void) {
  void *once = 0, *result = 0;
  int first = InitOnceExecuteOnce(&once, prepare, (void *)5, &result), second = InitOnceExecuteOnce(&once, prepare, (void *)5, &result);
  int third = InitOnceExecuteOnce(&once, prepare, (void *)6, &result);
  return first * 10000 + second * 1000 + third * 100 + count * 10 + ((word)result == 20);
}
EXPORT int environment(void) { return GetEnvironmentVariableW(L"PATH", 0, 0) * 1000 + GetLastError(); }
EXPORT unsigned path_of(char *to, unsigned room) { return GetModuleFileNameA(GetModuleHandleA("kernel32.dll"), to, room); }
EXPORT unsigned own_path(char *to, unsigned room) { return GetModuleFileNameA(0, to, room); }
EXPORT int write_nothing(void) { unsigned written = 5; return WriteFile(GetStdHandle(-11), (void *)16, 6, &written, 0) * 10000 + written * 1000 + GetLastError(); }
EXPORT int call(function *at) { return at(0, 0) + 1; }
EXPORT unsigned write_text(void) { unsigned written; WriteFile(GetStdHandle(-11), "hello\n", 6, &written, 0); return written; }

EXPORT int to_wide(const char *from, wide *to, int room) { return MultiByteToWideChar(65001, 0, from, -1, to, room); }
EXPORT int is_text(const char *from) { return MultiByteToWideChar(0, 8, from, -1, 0, 0) ? 1 : -(int)GetLastError(); }
EXPORT int to_bytes(const wide *from, char *to, int room) { return WideCharToMultiByte(65001, 0, from, -1, to, room, 0, 0); }
EXPORT int other_page(void) { return MultiByteToWideChar(932, 0, "a", -1, 0, 0); }
EXPORT int kinds(const wide *from, unsigned short *to) { return GetStringTypeW(1, from, -1, to); }
EXPORT int upper(const wide *from, wide *to, int room) { return LCMapStringW(0x7f, 0x200, from, -1, to, room); }
