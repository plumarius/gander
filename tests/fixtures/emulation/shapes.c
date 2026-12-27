/* A library that uses another one, and a variable of the program. */
#include <stdlib.h>
#include <string.h>

struct shape { int width, height; char *name; };
extern struct shape *current_shape; /* in the program */
extern int base_ready, base_scales[], base_scale(int, int), base_double(int);
extern __thread int base_errors;

int shape_count = 3; /* the program copies it */
int *third_scale = &base_scales[2];
static __thread int areas = 5;
static int ready;

__attribute__((constructor)) static void start_shapes(void) { ready = base_ready + 1; }

int shapes_ready(void) { return ready; }
int next_area(void) { return ++areas; }
int errors_of_base(void) { return base_errors; }
int read_third(void) { return *third_scale; }
int count_shape(void) { return ++shape_count; }

int current_area(int power) {
	if (!current_shape) return 0;
	areas++;
	return base_scale(current_shape->width * current_shape->height, power);
}

/* Bug: the size does not count the zero at the end. */
char *copy_name(const char *name) {
	char *copy = malloc(strlen(name));
	strcpy(copy, name);
	return copy;
}

int twice(int value) { return base_double(value); }
