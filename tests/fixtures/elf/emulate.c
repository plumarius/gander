/* zig cc -target x86_64-linux-gnu.2.34 -O1 -g -fno-builtin -fno-sanitize=all -ffile-prefix-map=$PWD=/src -fPIC -shared emulate.c -o emulate.so */
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int last;

double mix(double a, float b, int c) { return a * b + c; }
long sum(long a, long b, long c, long d, long e, long f, long g, long h) { return a + b * 2 + c * 3 + d * 4 + e * 5 + f * 6 + g * 7 + h * 8; }
void upper(char *text) { for (; *text; text++) if (*text >= 'a' && *text <= 'z') *text -= 32; }
int read_it(int *from) { return *from; }
int divide(int a, int b) { return a / b; }
void spin(void) { for (volatile int i = 0;;) i++; }
__attribute__((optnone)) int depth(int count) { return count ? depth(count - 1) + 1 : 0; }
int process(void) { return last = getppid() + 1; }

/* Asks malloc for 16 bytes and writes `count`. */
int fill(int count) {
  char *bytes = malloc(16);
  for (int i = 0; i < count; i++) bytes[i] = i;
  last = bytes[3];
  free(bytes);
  return last;
}
int use_freed(void) {
  int *number = malloc(16);
  *number = 3;
  free(number);
  return *number;
}
void free_twice(void) { void *bytes = malloc(16); free(bytes); free(bytes); }
char *constant(void) { return strcpy("constant", "other"); }

static int sign(int value) { return (value > 0) - (value < 0); }
/* Uses the functions of libc, and writes what they give in `out`. */
void use_libc(char *out) {
  char a[64], *b = calloc(4, 16);
  strcpy(a, "one two"); strcat(a, " three"); strncpy(b, a, 5); strncat(b, "!", 1);
  out[0] = strlen(a); out[1] = strnlen(a, 4); out[2] = strchr(a, 't') - a; out[3] = strrchr(a, 't') - a; out[4] = strchr(a, 'z') == 0;
  out[5] = strchr(a, 0) - a; out[6] = sign(strcmp(a, b)); out[7] = sign(strcmp("a", "\xff")); out[8] = strncmp(a, b, 5); out[9] = sign(memcmp("a\0b", "a\0c", 3));
  out[10] = (char *)memchr(a, 'w', 20) - a; out[11] = memchr(a, 'w', 3) == 0; out[12] = stpcpy(b, "four") - b;
  memmove(a + 1, a, 10); memset(a + 12, '-', 3); a[15] = 0;
  char *copy = strdup(a), *part = strndup(a, 3);
  copy = realloc(copy, 100); part = realloc(part, 2);
  memcpy(out + 16, copy, 16); memcpy(out + 32, part, 2); memcpy(out + 34, b, 6);
  free(copy); free(part); free(b); free(0);
}

int *where;
int follow(void) { return *where; }
/* Asks malloc for `size` bytes, writes `count` zeros, and can free them. */
void clear(int size, int count, int frees) {
  volatile char *bytes = malloc(size);
  for (int i = 0; i < count; i++) bytes[i] = 0;
  if (frees) free((void *)bytes);
}

/* Results that are not only in rax or xmm0. */
struct pair { long first, second; };
struct pair both(long a) { return (struct pair){a, a + 1}; }
struct point { double x, y; };
struct point point(double x) { return (struct point){x, x}; }
_Complex double complex_of(double x) { return x; }

/* Never ends, and is most of the time in functions of libc. */
void spin_malloc(void) { for (;;) { char *volatile bytes = malloc(16); free(bytes); } }
