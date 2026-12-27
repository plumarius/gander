/* A program that comes with its libraries, in the order app -> shapes -> base. */
#include <stdio.h>

struct shape { int width, height; char *name; };
static struct shape first = {6, 7, "first"};
struct shape *current_shape = &first;

extern int shape_count, shapes_ready(void), next_area(void), errors_of_base(void), read_third(void), count_shape(void), current_area(int), twice(int), base_level(void);
extern char *copy_name(const char *);
__thread int turns = 11;

int log_level(void) { return 2; }

int report(void) {
	turns++;
	printf("ready %d\n", shapes_ready());
	printf("area %d\n", current_area(1));
	printf("wrong %d\n", current_area(9));
	printf("errors %d\n", errors_of_base());
	printf("next %d\n", next_area());
	printf("third %d\n", read_third());
	int counted = count_shape();
	printf("count %d %d\n", counted, shape_count);
	printf("twice %d\n", twice(21));
	printf("level %d\n", base_level());
	printf("turns %d\n", turns);
	return shape_count;
}

int main(int count, char **words) {
	if (count > 1) puts(copy_name(words[1]));
	return report() != 4;
}
