/* Functions that ask Windows for memory, and change what they can do with it. */
typedef unsigned long long word;
typedef struct { char *start, *origin; unsigned first_access; word size; unsigned state, access, type; } region;
__declspec(dllimport) void *VirtualAlloc(void *at, word size, unsigned how, unsigned access);
__declspec(dllimport) int VirtualFree(void *at, word size, unsigned how);
__declspec(dllimport) int VirtualProtect(void *at, word size, unsigned access, unsigned *before);
__declspec(dllimport) word VirtualQuery(const void *at, region *to, word size);
__declspec(dllimport) unsigned GetLastError(void);
__declspec(dllimport) void *GetProcessHeap(void);
__declspec(dllimport) void *HeapAlloc(void *heap, unsigned flags, word size);
extern char __ImageBase;
#define EXPORT __declspec(dllexport)
enum { PAGE = 0x1000, COMMIT = 0x1000, RESERVE = 0x2000, DECOMMIT = 0x4000, RELEASE = 0x8000, FREE = 0x10000 };
enum { NO_ACCESS = 1, READ = 2, DATA = 4, RUN = 0x20, ALL = 0x40 };

const volatile int constant = 7;
static region about(const void *at) { region found = {0}; VirtualQuery(at, &found, sizeof found); return found; }
/* The compiler knows that nobody can change it, so it must not see that this does. */
static void set_constant(int value) { volatile int *at = (volatile int *)&constant; __asm__("" : "+r"(at)); *at = value; }
/* `mov eax, value` and `ret` */
static void write_code(volatile char *to, int value) { to[0] = 0xb8, *(volatile int *)(to + 1) = value, to[5] = 0xc3; }
static int run(void *code) { return ((int (*)(void))code)(); }

/* As the start of MinGW does with the addresses of variables of other libraries. */
EXPORT int change_constant(void) {
  region found = about((void *)&constant);
  unsigned before = 0, now = 0;
  if (!VirtualProtect(found.start, found.size, DATA, &before)) return -1;
  set_constant(42);
  VirtualProtect(found.start, found.size, before, &now);
  return constant * 10000 + before * 100 + now;
}
EXPORT void write_constant(void) { change_constant(); set_constant(1); }
/* One bit for each thing that is as in the manual. */
EXPORT int describe(void) {
  char *made = VirtualAlloc(0, 3 * PAGE, COMMIT | RESERVE, DATA);
  unsigned before;
  region all = about(made + PAGE + 5);
  VirtualProtect(made + PAGE, 1, READ, &before);
  region first = about(made), second = about(made + PAGE), code = about((void *)describe);
  VirtualProtect(made + PAGE, 1, DATA, &before);
  region again = about(made);
  return (all.start == made + PAGE && all.origin == made && all.size == 2 * PAGE && all.state == COMMIT && all.access == DATA && all.type == 0x20000)
    | (first.size == PAGE && first.access == DATA) << 1 | (second.size == PAGE && second.access == READ && second.first_access == DATA) << 2
    | (code.origin == &__ImageBase && code.type == 0x1000000 && code.access == RUN) << 3 | (before == READ && again.size == 3 * PAGE) << 4
    | (about(0).state == FREE) << 5 | ((word)made % 0x10000 == 0 && (word)VirtualAlloc(0, PAGE, COMMIT, DATA) % 0x10000 == 0) << 6;
}
EXPORT int reserve(void) {
  char *made = VirtualAlloc(0, 2 * PAGE, RESERVE, DATA);
  int was_reserved = about(made).state == RESERVE;
  char *used = VirtualAlloc(made + PAGE, 1, COMMIT, DATA);
  used[5] = 3;
  VirtualFree(used, PAGE, DECOMMIT);
  VirtualAlloc(used, 1, COMMIT, DATA);
  return was_reserved * 100 + used[5] * 10 + (about(made).state == RESERVE);
}
EXPORT void write_reserved(void) { *(volatile char *)VirtualAlloc(0, PAGE, RESERVE, DATA) = 1; }
EXPORT void write_free(void) {
  volatile char *made = VirtualAlloc(0, PAGE, COMMIT | RESERVE, DATA);
  if (VirtualFree((void *)made, 0, RELEASE)) *made = 1;
}
EXPORT int bad_calls(void) {
  char *made = VirtualAlloc(0, PAGE, COMMIT | RESERVE, DATA);
  unsigned before;
  int is_wrong = VirtualProtect(made, PAGE, 3, &before) || GetLastError() != 87;
  is_wrong |= VirtualProtect(made, PAGE, READ, 0) || GetLastError() != 998;
  is_wrong |= VirtualProtect((void *)0x10000, PAGE, READ, &before) || GetLastError() != 487;
  is_wrong |= VirtualFree(made + 1, 0, RELEASE) || GetLastError() != 487;
  return is_wrong;
}
/* The code changes after it ran: first without a call that says so, and then as a careful program does. */
EXPORT int change_code(int first, int second, int third) {
  char *code = VirtualAlloc(0, PAGE, COMMIT | RESERVE, ALL);
  unsigned before;
  write_code(code, first);
  int result = run(code);
  write_code(code, second);
  result = result * 100 + run(code);
  VirtualProtect(code, PAGE, DATA, &before);
  write_code(code, third);
  VirtualProtect(code, PAGE, RUN, &before);
  return result * 100 + run(code);
}
/* The memory is of the heap, and only the program says that it can run. */
EXPORT int change_heap_code(int first, int second) {
  char *code = HeapAlloc(GetProcessHeap(), 0, PAGE);
  unsigned before;
  VirtualProtect(code, PAGE, ALL, &before);
  write_code(code, first);
  int result = run(code);
  write_code(code, second);
  return result * 100 + run(code);
}
EXPORT int run_free(void) {
  char *code = VirtualAlloc(0, PAGE, COMMIT | RESERVE, ALL);
  write_code(code, 1);
  int result = run(code);
  VirtualFree(code, 0, RELEASE);
  return result + run(code);
}
/* One bit for each thing that is as in the manual. */
EXPORT int describe_states(void) {
  char *given_back = VirtualAlloc(0, PAGE, COMMIT | RESERVE, DATA), *closed = VirtualAlloc(0, PAGE, COMMIT | RESERVE, DATA), *reserved = VirtualAlloc(0, PAGE, RESERVE, DATA);
  unsigned before;
  VirtualFree(given_back, 0, RELEASE);
  VirtualProtect(closed, PAGE, NO_ACCESS, &before);
  region first = about(given_back), second = about(closed), third = about(reserved);
  return (first.state == FREE && first.start + first.size <= closed) | (!VirtualFree(given_back, 0, RELEASE) && GetLastError() == 487) << 1
    | (second.state == COMMIT && second.access == NO_ACCESS) << 2 | (third.state == RESERVE && third.first_access == DATA) << 3
    | (!VirtualProtect(reserved, PAGE, DATA, &before) && GetLastError() == 487) << 4;
}
/* As a program that looks at all its memory. */
EXPORT int walk(void) {
  region found = {0};
  int parts = 0, used = 0;
  for (char *at = 0; parts < 100000 && VirtualQuery(at, &found, sizeof found); at = found.start + found.size) parts++, used += found.state == COMMIT;
  return parts < 100000 && used > 3;
}
EXPORT int run_data(void) {
  char *code = VirtualAlloc(0, PAGE, COMMIT | RESERVE, DATA);
  write_code(code, 1);
  return run(code);
}
/* The program has this memory before each input, as one that a packer made. */
#pragma section(".made", read, write, execute)
__declspec(allocate(".made")) char made_place[PAGE] = {1};
EXPORT int check_made_place(const unsigned char *input, word size) {
  if (!size) return 0;
  write_code(made_place, input[0]);
  if (run(made_place) != input[0]) *(volatile int *)16 = 1;
  return input[0] > 'm' ? 1 : 2;
}
/* It writes to 0 when the code of another input runs. */
EXPORT int check_made_code(const unsigned char *input, word size) {
  if (!size) return 0;
  char *code = VirtualAlloc(0, PAGE, COMMIT | RESERVE, ALL);
  write_code(code, input[0]);
  if (run(code) != input[0]) *(volatile int *)16 = 1;
  return input[0] > 'm' ? 1 : 2;
}
