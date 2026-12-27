/* A program with exceptions: one that the function catches, and others that go out of it. */
#include <cstdio>
#include <link.h>
#include <stdexcept>
#include <string>

struct Guard { int *count; ~Guard() { ++*count; } };
struct BadHeader : std::runtime_error { using std::runtime_error::runtime_error; };
int guards;

__attribute__((noinline)) static int parse(const char *text) {
	Guard guard{&guards};
	if (*text != '#') throw BadHeader(std::string("bad header ") + text);
	return text[1] - '0';
}

extern "C" int read_header(const char *text) {
	try { return parse(text); }
	catch (const std::exception &error) { puts(error.what()); return -1; }
}
extern "C" int not_caught(const char *text) { return parse(text) + 1; }
extern "C" int throw_number(int value) { if (value > 3) throw value; return value; }
extern "C" int caught_outside(int value) { try { return throw_number(value); } catch (int found) { return found * 2; } }

/* Older programs look for the `catch` with this one. */
static int add_file(dl_phdr_info *info, size_t, void *count) {
	for (int i = 0; i < info->dlpi_phnum; i++) if (info->dlpi_phdr[i].p_type == PT_GNU_EH_FRAME) ++*(int *)count;
	return 0;
}
extern "C" int count_files(void) { int count = 0; dl_iterate_phdr(add_file, &count); return count; }

int main(int count, char **words) {
	printf("%d\n", read_header(count > 1 ? words[1] : "x"));
	printf("%d %d\n", caught_outside(9), guards);
}
