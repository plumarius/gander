/* A library that shares names with its program, and that asks another library which function to use. */
#include <sys/auxv.h>

extern int util_kind(void);
__thread int depth;
int limit = 1;

int lib_depth(void) { return depth; }
int lib_limit(void) { return limit; }

static int add_one(int value) { return value + 1; }
static int add_two(int value) { return value + 2; }
static int (*choose_add(void))(int) { return util_kind() && getauxval(AT_PAGESZ) == 4096 ? add_two : add_one; }
int add(int value) __attribute__((ifunc("choose_add")));

/* Two bugs, one in each function. */
__attribute__((noinline)) int read_first(const char *data) { return data[100000]; }
__attribute__((noinline)) int read_second(const char *data) { return data[200000]; }
/* A bug after some letters. Only who sees that one more letter is right gets there. */
int read_word(const char *data) { return data[0] == 'r' && data[1] == 'u' && data[2] == 'l' && data[3] == 'e' ? data[300000] : 0; }
int read_both(const char *data) { return data[0] == 'a' ? read_first(data) + 1 : read_second(data) + 2; }
