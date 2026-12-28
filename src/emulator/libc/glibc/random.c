#include "glibc.h"
#include <unistd.h>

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

/* musl does not have these. */
void glibc_arc4random_buf(void *to, size_t size) { getentropy(to, size); }
unsigned glibc_arc4random(void) { unsigned value; getentropy(&value, sizeof value); return value; }
unsigned glibc_arc4random_uniform(unsigned limit) { return limit ? glibc_arc4random() % limit : 0; }
