/* The names of this program go before those of its libraries. */
#include <stdio.h>

__thread int depth;
int limit = 2;
extern int lib_depth(void), lib_limit(void), add(int), util_trim(int), read_both(const char *), read_word(const char *);

int set_depth(void) { depth = 5; return lib_depth(); }
int add_forty(void) { return add(40); }
int get_limit(void) { return lib_limit(); }
int trim(void) { return util_trim(41); }
int parse(const char *data) { return read_both(data) + 1; }
int parse_word(const char *data) { return read_word(data) + 1; }

int main(int count, char **words) {
	if (count > 1) return parse(words[1]);
	printf("%d %d %d %d\n", set_depth(), add_forty(), get_limit(), trim());
	return 0;
}
