/* Small and big copies with the memcpy of libc, by its name and by a pointer. "copies-old" is the same with the first memcpy, as programs from before 2011 have it. */
#include <string.h>

#ifdef OLD
__asm__(".symver memcpy, memcpy@GLIBC_2.2.5");
#endif

static char from[0x4000], to[0x4000];
static void *(*volatile copy)(void *, const void *, size_t) = memcpy;

int main(int argc, char **argv) {
  size_t unit = 16 * argc; /* the compiler does not know the sizes, so it calls memcpy */
  memcpy(to, from, unit);
  memcpy(to, from, unit * 0x200);
  copy(to, from, unit * 2);
  copy(to, from, unit * 0x300);
  return 0;
}
