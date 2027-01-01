#include "glibc.h"
#include <pthread.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

/*
 * Mutexes, with the places of glibc, because a program can have one that no function prepared. There is only one thread, so waiting for one never ends.
 */
struct mutex { int lock; unsigned count; int owner; unsigned users; int kind; };
enum { NORMAL, RECURSIVE, CHECKED };
static int wait_forever(void *at, int value) { return syscall(SYS_futex, at, 128, value, 0); }

/* musl does not know the kind 3, PTHREAD_MUTEX_ADAPTIVE_NP. With one thread, it is a normal one. */
int glibc_pthread_mutexattr_settype(pthread_mutexattr_t *with, int kind) {
	if (kind & ~3) return EINVAL;
	with->__attr = (with->__attr & ~3) | kind;
	return 0;
}
int glibc_pthread_mutex_init(struct mutex *mutex, const pthread_mutexattr_t *with) {
	int kind = NORMAL;
	if (with) pthread_mutexattr_gettype(with, &kind);
	memset(mutex, 0, sizeof(pthread_mutex_t));
	mutex->kind = kind;
	return 0;
}
int glibc_pthread_mutex_destroy(struct mutex *mutex) { return mutex->lock ? EBUSY : 0; }
int glibc_pthread_mutex_trylock(struct mutex *mutex) {
	if (mutex->lock && (mutex->kind & 3) != RECURSIVE) return EBUSY;
	mutex->lock = mutex->owner = 1;
	mutex->count++;
	return 0;
}
int glibc_pthread_mutex_lock(struct mutex *mutex) {
	int error = glibc_pthread_mutex_trylock(mutex);
	if (error && (mutex->kind & 3) == CHECKED) return EDEADLK;
	return error ? wait_forever(mutex, 2) : 0;
}
int glibc_pthread_mutex_timedlock(struct mutex *mutex, const struct timespec *until) {
	(void)until;
	int error = glibc_pthread_mutex_trylock(mutex);
	return !error ? 0 : (mutex->kind & 3) == CHECKED ? EDEADLK : ETIMEDOUT;
}
int glibc_pthread_mutex_unlock(struct mutex *mutex) {
	if (!mutex->lock) return (mutex->kind & 3) == NORMAL || (mutex->kind & 3) == 3 ? 0 : EPERM;
	if ((mutex->kind & 3) == RECURSIVE && --mutex->count) return 0;
	mutex->lock = mutex->owner = mutex->count = 0;
	return 0;
}
int glibc_pthread_cond_wait(void *condition, struct mutex *mutex) { (void)mutex; return wait_forever(condition, 0); }
int glibc_pthread_cond_timedwait(void *condition, struct mutex *mutex, const struct timespec *until) { (void)condition; (void)mutex; (void)until; return ETIMEDOUT; }
int glibc_pthread_cond_clockwait(void *condition, struct mutex *mutex, clockid_t clock, const struct timespec *until) { (void)clock; return glibc_pthread_cond_timedwait(condition, mutex, until); }
