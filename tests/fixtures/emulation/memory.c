/* Functions that change what they can do with their memory. */
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
enum { PAGE = 4096 };

static void write_code(volatile char *to, int value) { to[0] = 0xb8, *(volatile int *)(to + 1) = value, to[5] = 0xc3; }
static int run(void *code) { return ((int (*)(void))code)(); }

int change_code(int first, int second) {
	char *code = mmap(0, PAGE, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	write_code(code, first);
	mprotect(code, PAGE, PROT_READ | PROT_EXEC);
	int result = run(code);
	mprotect(code, PAGE, PROT_READ | PROT_WRITE);
	write_code(code, second);
	mprotect(code, PAGE, PROT_READ | PROT_EXEC);
	return result * 100 + run(code);
}
/* `memcpy` is of the emulator, and not code of the program. */
int copy_code(int first, int second) {
	char *code = mmap(0, PAGE, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0), made[64] = {0};
	write_code(made, first);
	memcpy(code, made, sizeof made);
	int result = run(code);
	write_code(made, second);
	memcpy(code, made, sizeof made);
	return result * 100 + run(code);
}
void write_guard(void) {
	volatile char *made = mmap(0, 2 * PAGE, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	mprotect((char *)made + PAGE, PAGE, PROT_NONE);
	for (int i = 0; i <= PAGE; i++) made[i] = 1;
}
/* The page also has bytes that nobody asked for. */
void write_after_block(void) {
	volatile char *block = malloc(24);
	mprotect((void *)((unsigned long)block & -PAGE), PAGE, PROT_READ | PROT_WRITE);
	block[23] = 1;
	block[24] = 1;
}
int bad_calls(void) { return mprotect((void *)8, PAGE, PROT_READ) == -1 && mprotect((void *)0x100000, PAGE, PROT_READ) == -1; }
