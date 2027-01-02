/* A library that looks for what comes after it, and that has old versions of its functions. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdlib.h>

__thread int first_mine = 11;
int first_count = 7;
int level(void) { return 1; }
/* What the next file has. The program has a `level` too, and it is not after this one. */
int first_next(void) { int (*next)(void) = dlsym(RTLD_NEXT, "level"); return next(); }

/* It goes before the one of libc, which it can still find. */
const char *gnu_get_libc_version(void) { return "first"; }
const char *first_libc_version(void) { const char *(*next)(void) = dlsym(RTLD_NEXT, "gnu_get_libc_version"); return next(); }

static int chosen(void) { return 21; }
static int (*choose(void))(void) { return chosen; }
int first_chosen(void) __attribute__((ifunc("choose")));

int counted_1(void) { return 1; }
int counted_2(void) { return 2; }
int old_1(void) { return 31; }
__asm__(".symver counted_1,counted@FIRST_1\n.symver counted_2,counted@@FIRST_2\n.symver old_1,old@FIRST_1");

/* Nobody outside sees its name. */
static __attribute__((noinline)) int unnamed(void) { return 5; }
void *first_unnamed(void) { return unnamed; }
int first_same(void) { return dlsym(RTLD_DEFAULT, "calloc") == (void *)calloc; }
