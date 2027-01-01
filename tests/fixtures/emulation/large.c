/* What a large program, such as the JavaScript of Firefox, asks for when it starts. It prints only what is the same in each system. */
#define _GNU_SOURCE
#include <errno.h>
#include <pthread.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <unistd.h>
/* One number. C does not say which argument of printf runs first, so each call is alone. */
#define SHOW(value) printf("%d ", (int)(value))
enum { PAGE = 4096, READ_WRITE = PROT_READ | PROT_WRITE, HIDDEN = MAP_PRIVATE | MAP_ANONYMOUS };

int main(void);
static void locks(void) {
	pthread_mutexattr_t with;
	pthread_mutex_t lock;
	int kind = -1;
	pthread_mutexattr_init(&with);
	SHOW(pthread_mutexattr_settype(&with, PTHREAD_MUTEX_ADAPTIVE_NP));
	SHOW(pthread_mutexattr_settype(&with, 4));
	pthread_mutexattr_gettype(&with, &kind);
	SHOW(kind);
	pthread_mutex_init(&lock, &with);
	SHOW(pthread_mutex_lock(&lock));
	SHOW(pthread_mutex_trylock(&lock));
	SHOW(pthread_mutex_unlock(&lock));
	puts("locks");
}
static void thread(void) {
	pthread_attr_t with;
	void *at;
	size_t size;
	SHOW(pthread_getattr_np(pthread_self(), &with));
	SHOW(pthread_attr_getstack(&with, &at, &size));
	char *here = (char *)&with;
	SHOW(here >= (char *)at && here < (char *)at + size);
	SHOW(here - 0x10000 > (char *)at);
	cpu_set_t set;
	SHOW(sched_getaffinity(0, sizeof set, &set));
	SHOW(CPU_COUNT(&set) == sysconf(_SC_NPROCESSORS_ONLN));
	SHOW(getpid() == syscall(SYS_gettid));
	SHOW(prctl(PR_SET_NAME, "name"));
	puts("thread");
}
static int run(char *code, int value) {
	mprotect(code, PAGE, READ_WRITE);
	code[0] = 0xb8, *(int *)(code + 1) = value, code[5] = 0xc3;
	mprotect(code, PAGE, PROT_READ | PROT_EXEC);
	return ((int (*)(void))code)();
}
/* It keeps some addresses, and then asks for memory in them. */
static void code(void) {
	char *all = mmap(0, 8 * PAGE, PROT_NONE, HIDDEN, -1, 0), *one = all + 2 * PAGE;
	SHOW(mmap(one, PAGE, READ_WRITE, HIDDEN | MAP_FIXED, -1, 0) == one);
	SHOW(run(one, 11));
	mmap(one, PAGE, READ_WRITE, HIDDEN | MAP_FIXED, -1, 0);
	SHOW(one[0]);
	SHOW(run(one, 33));
	SHOW(mmap(one + 1, PAGE, READ_WRITE, HIDDEN | MAP_FIXED, -1, 0) == MAP_FAILED);
	SHOW(errno);
	size_t large = (size_t)1 << 30;
	char *most = mmap(0, large, PROT_NONE, HIDDEN, -1, 0);
	SHOW(mmap(most, large, PROT_NONE, HIDDEN | MAP_FIXED, -1, 0) == most);
	puts("code");
}
static void advice(void) {
	volatile char *all = mmap(0, 3 * PAGE, READ_WRITE, HIDDEN, -1, 0);
	for (int i = 0; i < 3; i++) all[i * PAGE] = i + 1;
	mprotect((char *)all + PAGE, PAGE, PROT_READ);
	SHOW(madvise((char *)all, 3 * PAGE, MADV_WILLNEED));
	SHOW(madvise((char *)all, 2 * PAGE, MADV_DONTNEED));
	for (int i = 0; i < 3; i++) SHOW(all[i * PAGE]);
	SHOW(madvise((char *)all + 1, PAGE, MADV_DONTNEED));
	SHOW(errno);
	munmap((char *)all, 3 * PAGE);
	SHOW(madvise((char *)all, PAGE, MADV_DONTNEED));
	SHOW(errno);
	puts("advice");
}
/* Linux gives the bytes of the file again. gander does not have them, and stops. */
int forget_file(void) { return madvise((void *)((size_t)main & -PAGE), PAGE, MADV_DONTNEED); }
/* Linux gives the whole page, and the program has only the start of it. */
int cover_block(void) {
	void *at = aligned_alloc(PAGE, 100);
	return mmap(at, PAGE, READ_WRITE, HIDDEN | MAP_FIXED, -1, 0) == at;
}
int main(void) { locks(); thread(); code(); advice(); return 0; }
