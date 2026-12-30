// build.sh builds it, four times. What a DLL does before the program uses it, without the headers and the start code of Microsoft.
#define IMPORT extern "C" __declspec(dllimport)
#define EXPORT extern "C" __declspec(dllexport)
typedef unsigned long long word;
typedef void (*starter)();
typedef int (*checked_starter)();

IMPORT void _initterm(starter *at, starter *end);
IMPORT int _initterm_e(checked_starter *at, checked_starter *end);
IMPORT int _initialize_onexit_table(void **table);
IMPORT int _configure_narrow_argv(int mode);
IMPORT int _initialize_narrow_environment();
extern "C" void *_AddressOfReturnAddress();
IMPORT int rand_s(unsigned *to);
IMPORT void _lock(int number);
IMPORT void _unlock(int number);
IMPORT starter __dllonexit(starter function, starter **start, starter **end);
IMPORT int DisableThreadLibraryCalls(void *library);
IMPORT void InitializeSListHead(word *head);
IMPORT int IsProcessorFeaturePresent(unsigned feature);
IMPORT unsigned char RtlAddFunctionTable(const void *table, unsigned count, word base);
IMPORT int QueryPerformanceCounter(word *ticks);
IMPORT int OpenThing(const char *name);

// The compiler puts the constructors of the variables between these two, and `start` the functions that can fail.
#pragma section(".CRT$XCA", read)
#pragma section(".CRT$XCZ", read)
__declspec(allocate(".CRT$XCA")) starter first = 0;
__declspec(allocate(".CRT$XCZ")) starter last = 0;
#pragma comment(linker, "/merge:.CRT=.rdata")

volatile int forty = 40;
int checked, prepared;
struct Table { int key; Table() : key(forty + 2) {} } table;
alignas(16) word list[2] = {1, 2};
word began;
void at_exit() {}
int check() { return checked = 7, 0; }

/* What the start of a DLL of Microsoft and of MinGW does, and then what a DllMain does. Each function has to give what its manual says. */
extern "C" int start(void *image, unsigned reason, void *reserved) {
  if (reason != 1 || *(unsigned short *)image != 0x5a4d) return 0;
  // The code of Microsoft keeps its arguments in the 32 bytes above the return address.
  word *kept = (word *)_AddressOfReturnAddress() + 1;
  kept[0] = (word)image, kept[1] = reason;
  for (volatile int i = 0; i < 2000; i++);
  QueryPerformanceCounter(&began);
  void *exits[3];
  starter *begin = 0, *end = 0;
  checked_starter all[] = {0, check};
  if (_initialize_onexit_table(exits) || _configure_narrow_argv(1) || _initialize_narrow_environment()) return 0;
  _lock(8);
  if (__dllonexit(at_exit, &begin, &end) != at_exit || !RtlAddFunctionTable(&first, 1, (word)image)) return 0;
  _unlock(8);
  InitializeSListHead(list);
  if (_initterm_e(all, all + 2)) return 0;
  _initterm(&first, &last + 1);
  prepared = table.key * 100 + checked;
  return DisableThreadLibraryCalls(image);
}
/* The other half of the register is not a part of the result. */
extern "C" word refuse(void *image, unsigned reason, void *reserved) { return start(image, reason, reserved) ? 1ull << 32 : 1; }
extern "C" int need(void *image, unsigned reason, void *reserved) { return start(image, reason, reserved) ? OpenThing("name") : 1; }

EXPORT int by_constructor() { return table.key; }
EXPORT word last_two(word a, word b, word c, word d, word e, word f) { return e | f; }
EXPORT int is_later() {
  word now;
  return QueryPerformanceCounter(&now) && now >= began && began > 0;
}
EXPORT int by_main() { return prepared; }
EXPORT word list_head() { return list[0] | list[1]; }
/* A bit for each feature of the processor. */
EXPORT word features() {
  word all = 0;
  for (unsigned i = 0; i < 64; i++) all |= (word)(IsProcessorFeaturePresent(i) != 0) << i;
  return all;
}
/* 22 is EINVAL. */
EXPORT word two_numbers() {
  unsigned one = 0, other = 0;
  if (rand_s(0) != 22 || rand_s(&one) || rand_s(&other) || one == other) return 0;
  return (word)one << 32 | other;
}
/* It only writes there when the constructor ran. */
EXPORT int find_key(const char *text, word size) {
  if (table.key && size > 0 && text[0] == table.key) *(volatile int *)0x10 = 1;
  return size;
}

#ifdef USER
/* The constructor of this one calls another DLL, which has to be ready. */
IMPORT int by_other();
int taken = by_other() + 1;
EXPORT int by_library() { return taken; }
#endif
