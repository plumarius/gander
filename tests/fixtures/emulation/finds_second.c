/* A library with the older table of names only. It does not say that it needs libc, or that `free` is a function. Only libfirst.so needs it. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdlib.h>

int second_only = 3;
int level(void) { return 2; }
void *second_next(void) { return dlsym(RTLD_NEXT, "level"); }
void *second_free(void) { return free; }
