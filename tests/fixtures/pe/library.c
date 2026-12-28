/* build.sh builds it. The parts of a PE file that only some programs have, without the headers of Windows. */
#define IMPORT __declspec(dllimport)
typedef unsigned long long word;
struct pair { long long first, second; };
struct entry { struct entry *next; int used; double weight; struct pair pair; };

IMPORT int open_log(const char *name);
IMPORT int write_log(int log, long long value); // log.dll only gives it a number
IMPORT int late(int value); // the program looks for it at the first call
IMPORT __declspec(noreturn) void ExitProcess(unsigned code);

int _fltused, total;
word _tls_index;

__declspec(dllexport) long long update(struct entry *entry, double weight, int used, struct pair pair, long long fifth, struct entry *sixth) {
  entry->weight = weight;
  entry->used = used;
  entry->pair = pair;
  sixth->used = write_log(open_log("update"), fifth);
  return entry->pair.second + sixth->pair.first;
}

int hidden(int value) { return late(value) + 1; }
static int twice(int value) { return value * 2; }
int (*const volatile steps[])(int) = {hidden, twice};

__declspec(dllexport) int run(int step, int value) {
  if (step > 1) ExitProcess(3);
  return steps[step](value);
}

void on_thread(void *image, unsigned reason, void *reserved) { total += reason; }
int start(void *image, unsigned reason, void *reserved) { return 1; }

// What the C library of Microsoft has. The linker looks for these names.
void *__delayLoadHelper2(const void *library, void **slot) { return 0; }
void (*const callbacks[])(void *, unsigned, void *) = {on_thread, 0};
char thread_start, thread_end;
const struct { const void *start, *end, *index, *callbacks; unsigned zeros, flags; } _tls_used = {&thread_start, &thread_end, &_tls_index, callbacks};
static void check(void) {}
__attribute__((naked)) static void dispatch(void) { __asm__("jmp *%rax"); }
void (*const check_pointer)(void) = check, (*const __guard_dispatch_icall_fptr)(void) = dispatch;
