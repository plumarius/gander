/* The library that "shapes" needs. */
#include <stddef.h>

int base_ready;
__thread int base_errors = 7;
int base_scales[4] = {1, 10, 100, 1000};

__attribute__((constructor)) static void start_base(void) { base_ready = 42; }

int base_scale(int value, int power) {
	if (power > 3) { base_errors++; return -1; }
	return value * base_scales[power];
}

/* The program has one too, and the system uses that one. */
int log_level(void) { return 1; }
int base_level(void) { return log_level(); }

/* The system runs "choose_double" to know which function this is. */
static int slow_double(int value) { return value + value; }
static int (*choose_double(void))(int) { return slow_double; }
int base_double(int value) __attribute__((ifunc("choose_double")));
