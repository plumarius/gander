/* build.sh builds it. Functions to run in the emulator, without the headers of Windows. */
#define EXPORT __declspec(dllexport)
#define IMPORT __declspec(dllimport)
typedef unsigned long long word;
typedef unsigned short wide;

IMPORT void *malloc(word size);
IMPORT void free(void *at);
IMPORT int strcmp(const char *a, const char *b);
IMPORT word wcslen(const wide *text);
IMPORT void qsort(void *all, word count, word size, int (*compare)(const void *, const void *));
IMPORT int rand(void);
IMPORT int printf(const char *format, ...);
IMPORT void *GetProcessHeap(void);
IMPORT void *HeapAlloc(void *heap, unsigned flags, word size);
IMPORT int HeapFree(void *heap, unsigned flags, void *at);
IMPORT void *VirtualAlloc(void *at, word size, unsigned how, unsigned access);
IMPORT int OpenThing(const char *name);
IMPORT void *shim_alloc(void *heap, unsigned flags, word size); // of a library that only leads to HeapAlloc
IMPORT void *HeapReAlloc(void *heap, unsigned flags, void *old, word size);
IMPORT int vprintf(const char *format, __builtin_va_list list);
IMPORT int _snprintf(char *to, word room, const char *format, ...);
IMPORT int strcpy_s(char *to, word room, const char *from);
IMPORT int memmove_s(void *to, word room, const void *from, word size);
IMPORT int *_errno(void);
IMPORT void *CreateFileW(const wide *name, unsigned access, unsigned share, void *security, unsigned how, unsigned flags, void *like);
IMPORT unsigned GetLastError(void);
IMPORT word VirtualQuery(const void *at, void *info, word size);

int _fltused, seen;
unsigned _tls_index;
#pragma section(".tls")
#pragma section(".tls$ZZZ")
__declspec(allocate(".tls")) char tls_start = 0;
__declspec(allocate(".tls$ZZZ")) char tls_end = 0;
__declspec(thread) int counter = 5, empty;
/* The image starts with "MZ". */
static void on_thread(void *image, unsigned reason, void *reserved) { seen = reason * 10 + (*(wide *)image == 0x5a4d); }
static void (*const callbacks[])(void *, unsigned, void *) = {on_thread, 0};
const struct { const void *start, *end, *index, *callbacks; unsigned zeros, flags; } _tls_used = {&tls_start, &tls_end, &_tls_index, callbacks};

EXPORT double mix(double a, int b, double c) { return a * b + c; }
EXPORT word sum(word a, word b, word c, word d, word e, word f) { return a + b * 2 + c * 3 + d * 4 + e * 5 + f * 6; }
/* Asks malloc for 16 bytes and writes `count`. */
EXPORT int fill(int count) {
  volatile char *bytes = malloc(16);
  for (int i = 0; i < count; i++) bytes[i] = i;
  int last = bytes[3];
  free((void *)bytes);
  return last;
}
EXPORT int free_twice(void) {
  void *heap = GetProcessHeap(), *bytes = HeapAlloc(heap, 8, 16);
  return HeapFree(heap, 0, bytes) + HeapFree(heap, 0, bytes);
}
EXPORT int is_password(const char *text) { return strcmp(text, "goose") == 0; }
EXPORT int compare_texts(const char *a, const char *b) { return strcmp(a, b); }
static int compare(const void *a, const void *b) { return *(const int *)a - *(const int *)b; }
EXPORT void order(int *all, int count) { qsort(all, count, sizeof *all, compare); }
EXPORT word letters(const wide *text) { return wcslen(text); }
EXPORT int show(int value) { return printf("%05d %s %.2f %I64d %ls\n", value, "text", 2.5, -5000000000ll, L"wide\x20ac"); }
EXPORT int random_number(void) { return rand(); }
EXPORT int next(void) { counter += 2; return counter * 100 + ++empty; }
EXPORT int was_seen(void) { return seen; }
EXPORT int open_thing(void) { return OpenThing("name") + 1; }
EXPORT word ask_system(void) { word result; __asm__ volatile("syscall" : "=a"(result) : "a"(0x18) : "rcx", "r11"); return result; }
EXPORT void fail_fast(void) { __asm__ volatile("int $0x29"); }
EXPORT void *for_code(void) { return VirtualAlloc(0, 4096, 0x3000, 0x40); }
/* Nothing is at the address that it prefers, so it takes another one. */
EXPORT int choose_place(void) {
  char *at = VirtualAlloc((void *)0x10000000, 4096, 0x3000, 4);
  if (!at) at = VirtualAlloc(0, 8192, 0x2000, 4);
  return *(char *)VirtualAlloc(at + 4096, 4096, 0x1000, 4) + 1;
}
EXPORT int use_shim(void) { return ((char *)shim_alloc(0, 8, 4))[3] + 1; }
EXPORT int say(const char *format, ...) {
  __builtin_va_list list;
  __builtin_va_start(list, format);
  return vprintf(format, list);
}
/* With no room, `_snprintf` writes no zero, `strcpy_s` reads no more than the room, and `memmove_s` writes nothing. */
EXPORT int cut(char *to, const char *from) { return _snprintf(to, 4, "%s", from); }
EXPORT int copy(char *to, const char *from) { return strcpy_s(to, 4, from); }
EXPORT int move(char *to, const char *from) { return memmove_s(to, 4, from, 8); }
EXPORT int in_place(void) {
  char *bytes = HeapAlloc(0, 8, 16);
  return HeapReAlloc(0, 16, bytes, 8) == bytes && HeapReAlloc(0, 16, bytes, 17) == 0 && bytes[0] == 0;
}
EXPORT int error_after_printf(void) { return *_errno() = 0, printf("%d\n", 5), *_errno(); }
/* It uses more than a page of the stack, so it looks at the limit that the system wrote. */
void __chkstk(void);
__asm__(".globl __chkstk\n__chkstk: pushq %rcx\nmovq %gs:16, %rcx\ncmpq %rcx, %rsp\nja 1f\nint3\n1: popq %rcx\nret");
EXPORT int large_frame(int at) { volatile char all[8000]; all[at] = 7; return all[at]; }
/* Three of the arguments are on the stack. */
EXPORT void *open_file(const wide *name) { return CreateFileW(name, 0x80000000, 1, 0, 3, 0x80, 0); }
/* 5 is ERROR_ACCESS_DENIED, and 0x10000 is MEM_FREE. The last one only looks at the first byte of `state`, which is 0 for MEM_COMMIT and others. */
EXPORT int why(const void *at) {
  struct { void *base, *whole; unsigned first; word size; unsigned state, access, kind; } info;
  if (GetLastError() == 5) return OpenThing("denied") + 1;
  VirtualQuery(at, &info, sizeof info);
  if (info.state == 0x10000) return OpenThing("free") + 2;
  if (*(volatile char *)&info.state == 0) return OpenThing("low") + 3;
  return 0;
}
