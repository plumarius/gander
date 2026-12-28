#include "cases.h"
#include <fnmatch.h>
#include <regex.h>
TEST(fnmatch) {
	static const char *const patterns[] = {"", "*", "?", "a*", "*.c", "[a-c]", "[!a-c]", "[^a-c]", "[]a]", "[", "[a", "[a-", "a\\*", "a\\", "\\a", "**", "*/b", "a/*", "a?b", "[[:alpha:]]*", "[[:digit:]]", "[[:none:]]", "[[.a.]]", "[[=a=]]", "*.@(jpg|png)", "!(a*)", "+(ab)", "?(a)b", "*(a|b)", "@(a", "A*", "*a*b*", "[/]", ".*", "[.]a", "[c-a]", "[a-c]b", "[]-a]"};
	static const char *const names[] = {"", "a", "b", "x.c", "a.jpg", "a/b", "a*", ".a", "a/.b", "ab", "abab", "A", "\\", "[", "5", "a\\", "a-b", "]", "@(a", "/", "\xc3\xb1", "\xff"};
	static const int flags[] = {0, FNM_PATHNAME, FNM_NOESCAPE, FNM_PERIOD, FNM_CASEFOLD, FNM_LEADING_DIR, FNM_EXTMATCH, FNM_PATHNAME | FNM_PERIOD};
	IN_BOTH EACH(f, flags) EACH(i, patterns) { printf("%d %s:", flags[f], patterns[i]); EACH(j, names) printf(" %d", fnmatch(patterns[i], names[j], flags[f])); puts(""); }
}
static const char *const EXPRESSIONS[] = {"", "a", "abc", "a*", "a+", "a?", "(a)(b)", "(a|b)*c", "a|b", "^a", "a$", "^$", "[a-c]+", "[^a-c]", "[[:digit:]]+", "a{2}", "a{1,2}b", "a{2,}", "(ab)\\1", "\\(a\\)\\1", "a\\{2\\}", "a\\+", "a\\|b", "\\w+", "\\bab", "\\<a", "a\\>", "\\s", "\\S+", "\\W", "(", ")", "[", "a**", "*a", "+a", "a{", "a{1", "a{2,1}", "[b-a]", "[[:none:]]", "\\", "()", "(a*)*", "(a*)+b", "(^a)", "a.c", "\\.", "[]a]", "x*", "(a|ab)(c|bcd)(d*)", "((a)|b)*", "\\`a", "\\'", "\\Bb", "a{,2}", "a{99999}", "|a", "a||b", "[a", "\\d"};
static const char *const SUBJECTS[] = {"", "a", "ab", "abc", "aabb", "xaby", "abab", "abcd", "ABC", "123 a", "a\nb", "\xc3\xb1", "(", ".", " ", "a{", "+a", "*a", "_b"};
static void expressions(int kind) {
	EACH(i, EXPRESSIONS) {
		regex_t compiled; int error = regcomp(&compiled, EXPRESSIONS[i], kind); printf("%s: %d: %d", EXPRESSIONS[i], kind, error);
		if (error) { char why[80]; printf(" %zu %s\n", regerror(error, &compiled, why, 80), why); continue; }
		printf(" %zu\n", compiled.re_nsub);
		EACH(j, SUBJECTS) for (int f = 0; f < 3; f++) { regmatch_t at[4]; memset(at, 0xee, sizeof at); int no = regexec(&compiled, SUBJECTS[j], 4, at, f); if (no) continue; printf("%s: %d %zu %d", EXPRESSIONS[i], kind, j, f); for (int k = 0; k < 4; k++) printf(" %d,%d", at[k].rm_so, at[k].rm_eo); puts(""); }
		regfree(&compiled);
	}
}
TEST(regexec) { expressions(0); expressions(REG_EXTENDED); }
TEST(regexec_flags) { expressions(REG_EXTENDED | REG_ICASE); expressions(REG_EXTENDED | REG_NEWLINE); expressions(REG_EXTENDED | REG_NOSUB); }
TEST(regerror) { for (int i = 0; i < 17; i++) { char to[80] = ""; size_t n = regerror(i, 0, to, 80); printf("%d %zu %s ", i, n, to); printf("%zu %s\n", regerror(i, 0, to, 5), to); } }
