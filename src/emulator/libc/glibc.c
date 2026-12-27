/*
 * Where a program can see that musl is not glibc: other results, or structs with another shape. `glibc_rand` is what `rand` is for a program of glibc.
 * They are made from what the manuals and the headers say, without code of glibc.
 */
#define _GNU_SOURCE
#include <ctype.h>
#include <errno.h>
#include <langinfo.h>
#include <limits.h>
#include <locale.h>
#include <pthread.h>
#include <regex.h>
#include <search.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>
#include "locale_impl.h"

/* Another name for `name`. */
#define ALSO(other, name) extern __typeof(name) other __attribute__((alias(#name)));

/*
 * Random numbers: x[i] = x[i - degree] + x[i - gap], and the result is x[i] without its last bit.
 */
struct random_state { int32_t *front, *back, *numbers; int kind, degree, gap; int32_t *end; };
static const struct { int bytes, degree, gap; } KINDS[] = {{8, 0, 0}, {32, 7, 3}, {64, 15, 1}, {128, 31, 3}, {256, 63, 1}};

int glibc_random_r(struct random_state *state, int32_t *result) {
	if (state->kind == 0) {
		*result = state->numbers[0] = (state->numbers[0] * 1103515245u + 12345u) & 0x7fffffff;
		return 0;
	}
	uint32_t sum = (uint32_t)*state->front + (uint32_t)*state->back;
	*state->front = sum;
	*result = sum >> 1;
	if (++state->front == state->end) state->front = state->numbers;
	if (++state->back == state->end) state->back = state->numbers;
	return 0;
}

int glibc_srandom_r(unsigned seed, struct random_state *state) {
	if (state->kind < 0 || state->kind > 4) return -1;
	int32_t *numbers = state->numbers, value = seed ? seed : 1, ignored;
	numbers[0] = value;
	if (state->kind == 0) return 0;
	for (int i = 1; i < state->degree; i++) {
		int64_t next = (16807 * (int64_t)value) % 2147483647;
		numbers[i] = value = next < 0 ? next + 2147483647 : next;
	}
	state->front = numbers + state->gap;
	state->back = numbers;
	for (int i = 0; i < 10 * state->degree; i++) glibc_random_r(state, &ignored);
	return 0;
}

/* The number before the others says the kind, and where `back` was. */
static void keep_place(struct random_state *state) { if (state->numbers) state->numbers[-1] = state->kind ? 5 * (state->back - state->numbers) + state->kind : 0; }
static void take(struct random_state *state, int32_t *numbers, int kind) {
	state->kind = kind;
	state->degree = KINDS[kind].degree;
	state->gap = KINDS[kind].gap;
	state->numbers = numbers;
	state->end = numbers + state->degree;
}
int glibc_initstate_r(unsigned seed, char *bytes, size_t size, struct random_state *state) {
	if (!state || size < 8) { errno = EINVAL; return -1; }
	int kind = 4;
	while (size < (size_t)KINDS[kind].bytes) kind--;
	keep_place(state);
	take(state, (int32_t *)bytes + 1, kind);
	glibc_srandom_r(seed, state);
	keep_place(state);
	return 0;
}
int glibc_setstate_r(char *bytes, struct random_state *state) {
	int32_t *numbers = (int32_t *)bytes + 1;
	int kind = numbers[-1] % 5, back = numbers[-1] / 5;
	if (kind < 0) { errno = EINVAL; return -1; }
	keep_place(state);
	take(state, numbers, kind);
	if (kind) {
		state->back = numbers + back;
		state->front = numbers + (back + state->gap) % state->degree;
	}
	return 0;
}

static int32_t usual_numbers[32];
static struct random_state usual;
static struct random_state *usual_state(void) {
	if (!usual.numbers) glibc_initstate_r(1, (char *)usual_numbers, sizeof usual_numbers, &usual);
	return &usual;
}
long glibc_random(void) { int32_t result; glibc_random_r(usual_state(), &result); return result; }
int glibc_rand(void) { return glibc_random(); }
void glibc_srandom(unsigned seed) { glibc_srandom_r(seed, usual_state()); }
ALSO(glibc_srand, glibc_srandom)
char *glibc_initstate(unsigned seed, char *bytes, size_t size) {
	char *before = (char *)(usual_state()->numbers - 1);
	return glibc_initstate_r(seed, bytes, size, &usual) ? 0 : before;
}
char *glibc_setstate(char *bytes) {
	char *before = (char *)(usual_state()->numbers - 1);
	return glibc_setstate_r(bytes, &usual) ? 0 : before;
}
int glibc_rand_r(unsigned *seed) {
	unsigned next = *seed, result = 0;
	for (int i = 0; i < 3; i++) {
		next = next * 1103515245 + 12345;
		result = (result << 10) ^ (next / 65536 % (i ? 1024 : 2048));
	}
	*seed = next;
	return result;
}

/*
 * Regular expressions: `regmatch_t` has two `int`, and `re_nsub` is at another place.
 */
struct pattern { regex_t *real; size_t unused[5], groups; size_t flags; };
struct match { int start, end; };

int glibc_regcomp(struct pattern *pattern, const char *text, int flags) {
	regex_t *real = malloc(sizeof *real);
	if (!real) return REG_ESPACE;
	int error = regcomp(real, text, flags);
	*pattern = (struct pattern){.real = real, .groups = error ? 0 : real->re_nsub, .flags = flags};
	if (error) free(real), pattern->real = 0;
	return error;
}
int glibc_regexec(const struct pattern *pattern, const char *text, size_t count, struct match *matches, int flags) {
	if (pattern->flags & REG_NOSUB) count = 0;
	size_t used = count > pattern->groups + 1 ? pattern->groups + 1 : count;
	regmatch_t *found = used ? malloc(used * sizeof *found) : 0;
	if (used && !found) return REG_ESPACE;
	int error = regexec(pattern->real, text, used, found, flags);
	for (size_t i = 0; !error && i < count; i++) matches[i] = i < used ? (struct match){found[i].rm_so, found[i].rm_eo} : (struct match){-1, -1};
	free(found);
	return error;
}
void glibc_regfree(struct pattern *pattern) {
	if (pattern->real) regfree(pattern->real);
	free(pattern->real);
	pattern->real = 0;
}
size_t glibc_regerror(int error, const struct pattern *pattern, char *to, size_t size) { return regerror(error, pattern ? pattern->real : 0, to, size); }

/*
 * Texts of errors. The usual `strerror_r` of glibc gives the text back.
 */
char *glibc_strerror(int error) {
	static char unknown[40];
	if (error == 0) return "Success";
	if (error > 0 && error < 134 && error != 41 && error != 58) return strerror(error);
	snprintf(unknown, sizeof unknown, "Unknown error %d", error);
	return unknown;
}
char *glibc_strerror_r(int error, char *to, size_t size) { (void)to; (void)size; return glibc_strerror(error); }
ALSO(glibc___strerror_r, glibc_strerror_r)
int glibc___xpg_strerror_r(int error, char *to, size_t size) {
	const char *text = glibc_strerror(error);
	if (size) snprintf(to, size, "%s", text);
	return text[0] == 'U' ? EINVAL : strlen(text) < size ? 0 : ERANGE;
}
char *glibc_basename(const char *path) { char *last = strrchr(path, '/'); return last ? last + 1 : (char *)path; }

/*
 * Locales. There are no files for them here, so only the ones that need none exist. Inline code of glibc, also in libstdc++, reads the tables for letters from the struct.
 */
struct locale {
	struct __locale_struct own;
	char skipped[13 * sizeof(void *) - sizeof(struct __locale_struct)];
	const unsigned short *kinds;
	const int *lower, *upper;
	const char *names[13];
};
static struct locale plain, utf8;
static int32_t lower[384], upper[384];

static void fill_tables(void) {
	if (lower[128 + 'A']) return;
	for (int i = -128; i < 256; i++) {
		lower[128 + i] = i == -1 ? -1 : i < 0 ? i + 256 : tolower(i);
		upper[128 + i] = i == -1 ? -1 : i < 0 ? i + 256 : toupper(i);
	}
}
static const int32_t *lower_at = lower + 128, *upper_at = upper + 128;
const int32_t **glibc___ctype_tolower_loc(void) { fill_tables(); return &lower_at; }
const int32_t **glibc___ctype_toupper_loc(void) { fill_tables(); return &upper_at; }
int glibc_tolower(int letter) { fill_tables(); return letter >= -128 && letter < 256 ? lower_at[letter] : letter; }
int glibc_toupper(int letter) { fill_tables(); return letter >= -128 && letter < 256 ? upper_at[letter] : letter; }

const unsigned short **__ctype_b_loc(void);
static struct locale *fill(struct locale *locale, struct __locale_struct own, const char *name) {
	fill_tables();
	*locale = (struct locale){.own = own, .kinds = *__ctype_b_loc(), .lower = lower_at, .upper = upper_at};
	for (int i = 0; i < 13; i++) locale->names[i] = name;
	return locale;
}
/* 0: "C". 1: the same with UTF-8. -1: it does not exist here. */
static int kind_of(const char *name) {
	if (!*name || !strcmp(name, "C") || !strcmp(name, "POSIX")) return 0;
	return !strcasecmp(name, "C.UTF-8") || !strcasecmp(name, "C.utf8") ? 1 : -1;
}
locale_t glibc_newlocale(int mask, const char *name, locale_t base) {
	int kind = kind_of(name);
	if (kind < 0) { errno = ENOENT; return 0; }
	if (!(mask & LC_CTYPE_MASK)) kind = base == (locale_t)&utf8;
	return (locale_t)(kind ? fill(&utf8, __c_dot_utf8_locale, "C.UTF-8") : fill(&plain, __c_locale, "C"));
}
ALSO(glibc___newlocale, glibc_newlocale)
locale_t glibc_duplocale(locale_t old) {
	return glibc_newlocale(LC_ALL_MASK, old == (locale_t)&utf8 || (old == LC_GLOBAL_LOCALE && MB_CUR_MAX > 1) ? "C.UTF-8" : "C", 0);
}
ALSO(glibc___duplocale, glibc_duplocale)
void glibc_freelocale(locale_t locale) { (void)locale; }
ALSO(glibc___freelocale, glibc_freelocale)

char *glibc_setlocale(int category, const char *name) {
	static const char *names[LC_ALL + 1];
	static char mixed[200];
	if (category < 0 || category > 12) { errno = EINVAL; return 0; }
	if (category > LC_ALL) return "C"; /* paper sizes, addresses and others, which musl does not have */
	if (!names[0]) for (int i = 0; i <= LC_ALL; i++) names[i] = "C";
	if (name) {
		int kind = kind_of(name);
		if (kind < 0) return 0;
		setlocale(category, kind ? "C.UTF-8" : "C");
		for (int i = 0; i <= LC_ALL; i++) if (category == LC_ALL || i == category) names[i] = !*name ? "C" : kind ? name : "C";
	}
	if (category != LC_ALL) return (char *)names[category];
	int is_same = 1;
	for (int i = 0; i < LC_ALL; i++) is_same &= !strcmp(names[i], names[0]);
	if (is_same) return (char *)names[0];
	snprintf(mixed, sizeof mixed, "LC_CTYPE=%s;LC_NUMERIC=%s;LC_TIME=%s;LC_COLLATE=%s;LC_MONETARY=%s;LC_MESSAGES=%s;LC_PAPER=C;LC_NAME=C;LC_ADDRESS=C;LC_TELEPHONE=C;LC_MEASUREMENT=C;LC_IDENTIFICATION=C", names[0], names[1], names[2], names[3], names[4], names[5]);
	return mixed;
}
char *glibc_nl_langinfo(nl_item item) { return item == CODESET && MB_CUR_MAX == 1 ? "ANSI_X3.4-1968" : nl_langinfo(item); }

/*
 * Mutexes, with the places of glibc, because a program can have one that no function prepared. There is only one thread, so waiting for one never ends.
 */
struct mutex { int lock; unsigned count; int owner; unsigned users; int kind; };
enum { NORMAL, RECURSIVE, CHECKED };
static int wait_forever(void *at, int value) { return syscall(SYS_futex, at, 128, value, 0); }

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

/*
 * Sorting. Two equal elements keep their order in glibc, and many programs count on it.
 */
typedef int compare(const void *, const void *, void *);
static void merge_sort(char *at, char *other, size_t count, size_t size, compare *order, void *with) {
	if (count < 2) return;
	size_t half = count / 2;
	char *left = at, *right = at + half * size, *middle = right, *end = at + count * size, *to = other;
	merge_sort(left, other, half, size, order, with);
	merge_sort(right, other, count - half, size, order, with);
	while (left < middle && right < end) {
		char **from = order(left, right, with) <= 0 ? &left : &right;
		memcpy(to, *from, size);
		to += size;
		*from += size;
	}
	memcpy(to, left, middle - left); /* what is left at the right is in its place */
	memcpy(at, other, to + (middle - left) - other);
}
void glibc_qsort_r(void *at, size_t count, size_t size, compare *order, void *with) {
	if (count < 2 || !size) return;
	char *other = malloc(count * size);
	if (!other) return qsort_r(at, count, size, order, with);
	merge_sort(at, other, count, size, order, with);
	free(other);
}
static int without(const void *a, const void *b, void *order) { return ((int (*)(const void *, const void *))order)(a, b); }
void glibc_qsort(void *at, size_t count, size_t size, int (*order)(const void *, const void *)) { glibc_qsort_r(at, count, size, without, order); }

/* It also works out the day of the week and of the year. */
char *glibc_strptime(const char *text, const char *format, struct tm *to) {
	int day = to->tm_mday, month = to->tm_mon, year = to->tm_year;
	char *end = strptime(text, format, to);
	if (end && to->tm_mday && (day != to->tm_mday || month != to->tm_mon || year != to->tm_year)) {
		struct tm same = {.tm_mday = to->tm_mday, .tm_mon = to->tm_mon, .tm_year = to->tm_year};
		timegm(&same);
		to->tm_wday = same.tm_wday;
		to->tm_yday = same.tm_yday;
	}
	return end;
}

/* musl does not have these. */
void glibc_arc4random_buf(void *to, size_t size) { getentropy(to, size); }
unsigned glibc_arc4random(void) { unsigned value; getentropy(&value, sizeof value); return value; }
unsigned glibc_arc4random_uniform(unsigned limit) { return limit ? glibc_arc4random() % limit : 0; }

/* A time without a zone is "GMT" there. */
struct tm *glibc_gmtime_r(const time_t *when, struct tm *to) {
	struct tm *found = gmtime_r(when, to);
	if (found) found->__tm_zone = "GMT";
	return found;
}
struct tm *glibc_gmtime(const time_t *when) {
	static struct tm last;
	return glibc_gmtime_r(when, &last);
}
