/*
 * Functions that use libc and the system. In a program that cannot move, `stdout` is a copy in the program.
 * zig cc -target x86_64-linux-gnu.2.36 -O1 -g -no-pie -fno-builtin -fno-sanitize=all -ffile-prefix-map=$PWD=/src outside.c -o outside
 */
#include <errno.h>
#include <error.h>
#include <fcntl.h>
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

/* The linker makes the copy only when the code uses the address itself. */
static FILE *output(void) { FILE *file; __asm__("mov stdout, %0" : "=r"(file)); return file; }
int hello(const char *who, int times) { fprintf(output(), "hello %s\n", who); return printf("%d %.2Lf", times, times / 8.0L); }

static int by_value(const void *a, const void *b) { return *(const int *)a - *(const int *)b; }
int sorted(int *numbers, int count) { qsort(numbers, count, sizeof *numbers, by_value); return numbers[0]; }
static int fails(const void *a, const void *b) { return strlen(a) + strlen((const char *)(long)*(const int *)b); }
void sort_that_fails(int *numbers) { qsort(numbers, 2, sizeof *numbers, fails); }
void read_null(void) { snprintf(0, 5, "%s", "text"); }

int read_file(const char *path) {
  char bytes[8];
  int file = open(path, O_RDONLY);
  if (file < 0) error(2, ENOENT, "%s", path);
  return read(file, bytes, sizeof bytes);
}
int line_size(void) { char line[20]; return fgets(line, sizeof line, stdin) ? strlen(line) : -1; }

extern char *__strcpy_chk(char *to, const char *from, size_t size);
void copy(const char *text) { char bytes[8]; __strcpy_chk(bytes, text, sizeof bytes); }
__attribute__((noinline)) int pid(void) { return getpid(); }
int next_pid(void) { return pid() + 1; }

static sigjmp_buf before;
__attribute__((noinline)) int first_letter(const char *text) { if (!*text) siglongjmp(before, 3); return *text; }
int first_letter_or_error(const char *text) { int error = sigsetjmp(before, 1); return error ? -error : first_letter(text); }

int main(void) { return hello("nobody", next_pid()); }
