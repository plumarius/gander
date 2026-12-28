/* `main` runs the cases on a real Linux. `emulate` runs only `run_strlen` and the others. */
#include "cases.h"
#define ONE(name) \
	void test_##name(void); \
	void run_##name(void) { setvbuf(stdout, 0, _IOFBF, 1 << 16); test_##name(); fflush(stdout); }
#include "names.h"
#undef ONE
int main(int count, char **words) {
	if (count < 2) return 1;
#define ONE(name) if (!strcmp(words[1], #name)) return run_##name(), 0;
#include "names.h"
	return 1;
}
