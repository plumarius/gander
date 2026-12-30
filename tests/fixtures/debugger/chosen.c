/* Two functions that the program chooses with the same code when it starts, as `wcslen` and `__wcslen` in a static glibc. It only calls the first one. */
typedef struct { unsigned long at, kind, chooses; } Relocation;
extern const Relocation __rela_iplt_start[], __rela_iplt_end[];

static int twice(int number) { return number * 2; }
static void *choose(void) { return twice; }
int first(int) __attribute__((ifunc("choose")));
int second(int) __attribute__((ifunc("choose")));

static void leave(int code) {
  __asm__ volatile("syscall" : : "a"(60), "D"(code) : "rcx", "r11");
}

__attribute__((force_align_arg_pointer)) void _start(void) {
  for (const Relocation *each = __rela_iplt_start; each < __rela_iplt_end; each++) *(void **)each->at = ((void *(*)(void))each->chooses)();
  volatile int number = 3;
  if (number == 4) second(number);
  leave(first(number));
}
