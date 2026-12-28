/*
 * Where a program can see that musl is not glibc: other results, other texts, or structs with another shape. `glibc_rand` is what `rand` is in libc-glibc.so, also
 * for the functions of musl that call it: `perror` prints the text of `glibc_strerror`. The one of musl is then `__real_rand`.
 * All is made from what the manuals and the headers say, and from what programs print (tools/same-libc). There is no code of glibc.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <limits.h>
#include <locale.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include "locale_impl.h"

/* Another name for `name`. */
#define ALSO(other, name) extern __typeof(name) other __attribute__((alias(#name)));
/* The one of musl. */
#define REAL(name) extern __typeof(name) __real_##name;
#define COUNT(list) (sizeof(list) / sizeof *(list))
/* The function goes on, but with these values glibc can give another result: `emulate` says this text. Only the first ones are kept. */
void gander_note(const char *text);
/* The locale "C", which has only ASCII. */
#define IS_ASCII (!CURRENT_UTF8)
