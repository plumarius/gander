#include "cases.h"
#pragma GCC diagnostic ignored "-Wformat"
static const char *const INPUTS[] = {"", " ", "12", " 12 34", "-5", "+7", "0x1f", "0b11", "010", "08", "abc", "12abc", "abc def", "1.5", "-1e3x", "inf", "nan", "a,b", "[x]", "99999999999999999999", "12:34:56", "%5", "\xc3\xb1", "0x", "1e", "-", "a\nb"};
/* Each program has one of the two: before C23, 0b11 is 0. */
int __isoc99_sscanf(const char *, const char *, ...);
int __isoc23_sscanf(const char *, const char *, ...);
#define SCAN(name) \
	TEST(name) { \
		static const char *const numbers[] = {"%d", "%i", "%u", "%x", "%o", "%2d", "%*d%d", "%d%n", " %d", "%hhd", "%hd", "%p", "%d:%d", "%d,%d", "%b"}; \
		EACH(i, numbers) EACH(j, INPUTS) { long a = -9, b = -9; errno = 0; int n = name(INPUTS[j], numbers[i], &a, &b); printf("%s ", numbers[i]); show(INPUTS[j]); printf(" %d %lx %lx\n", n, a, b); } \
		static const char *const texts[] = {"%s", "%3s", "%c", "%2c", "%[a-c]", "%[^,]", "%[]x[]", "%*s%s", "%[^\n]", " %c", "%[a-]", "%3[a-z]", "%%%s"}; \
		EACH(i, texts) EACH(j, INPUTS) { char a[60], b[60]; memset(a, 0, 60); memset(b, 0, 60); int n = name(INPUTS[j], texts[i], a, b); printf("%s ", texts[i]); show(INPUTS[j]); printf(" %d ", n); show(a); puts(""); } \
		static const char *const floats[] = {"%lf", "%3lf", "%le", "%la"}; \
		EACH(i, floats) EACH(j, INPUTS) { double a = -9; int n = name(INPUTS[j], floats[i], &a); printf("%s ", floats[i]); show(INPUTS[j]); printf(" %d %a\n", n, a); } \
		long long l = 0; float f = 0; char *m = 0, *q = 0; int n = -1; short h = 0; \
		printf("%d %lld ", name("123456789012", "%lld", &l), l); printf("%d %f ", name("1.25", "%f", &f), f); printf("%d %s ", name("hello world", "%ms", &m), m); printf("%d %s ", name("hello", "%m[a-h]", &q), q); \
		printf("%d %d %d\n", name("70000 x", "%hd%n", &h, &n), h, n); printf("%d ", name("5 6", "%2$d %1$d", &n, &(int){0})); printf("%d\n", n); free(m); free(q); \
	}
SCAN(__isoc99_sscanf) SCAN(__isoc23_sscanf)
TEST(swscanf) { int a = 0; char b[20] = ""; wchar_t c[20] = L""; printf("%d ", swscanf(L"12 abc def", L"%d %s %ls", &a, b, c)); printf("%d %s ", a, b); show_wide(c); }
TEST(fscanf) { char text[] = "10 20\nabc 1.5\n"; FILE *file = fmemopen(text, strlen(text), "r"); int a, b; char c[20]; float d; printf("%d ", fscanf(file, "%d%d", &a, &b)); printf("%d ", fscanf(file, "%s%f", c, &d)); printf("%d %d %s %f %d %d\n", a, b, c, d, fscanf(file, "%d", &a), feof(file) != 0); }
