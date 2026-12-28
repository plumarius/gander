#include "cases.h"
#include <float.h>
#include <math.h>
#include <monetary.h>
#include <wchar.h>

/* Prints the format, the result and the text. */
#define P(format, ...) do { char to[600] = ""; errno = 0; int n = snprintf(to, sizeof to, format, ##__VA_ARGS__); show(format); printf(" %d %s ", n, n < 0 ? strerrorname_np(errno) : ""); show(to); puts(""); } while (0)
#pragma GCC diagnostic ignored "-Wformat"
TEST(snprintf_integers) {
	static const char *const formats[] = {"%d", "%i", "%5d", "%-5d|", "%05d", "%+d", "% d", "%.3d", "%.0d", "%8.3d", "%-8.3d|", "%08.3d", "%'d", "%u", "%x", "%X", "%#x", "%#o", "%o", "%#.0x", "%#.0o", "%hhd", "%hd", "%hhu", "%hx", "%c", "%b", "%#b", "%B", "%+ d", "%-05d|", "%I" "d"};
	static const int values[] = {0, 1, -1, 42, 123456, INT_MAX, INT_MIN};
	EACH(i, formats) EACH(j, values) P(formats[i], values[j]);
	static const char *const longs[] = {"%ld", "%lld", "%lx", "%lu", "%jd", "%zu", "%td", "%qd", "%Ld", "%020ld", "%p", "%20p|", "%-20p|"};
	static const long more[] = {0, -1, LONG_MAX, LONG_MIN, 0x1234567890};
	EACH(i, longs) EACH(j, more) P(longs[i], more[j]);
}
TEST(snprintf_floats) {
	static const char *const formats[] = {"%f", "%.0f", "%#.0f", "%.1f", "%.3f", "%10.2f", "%-10.2f|", "%010.2f", "%+f", "% f", "%e", "%.0e", "%E", "%g", "%G", "%#g", "%.3g", "%.0g", "%.17g", "%a", "%A", "%.0a", "%.2a", "%.20a", "%20a", "%020a", "%'f", "%'.2f", "%.30f", "%F"};
	static const double values[] = {0, -0.0, 1, 0.5, 1.5, 2.5, 0.1, 123.456, -1234567.891, 1e15, 1e16, 1e-5, 1e-4, 1e100, DBL_MAX, DBL_MIN, 4.9e-324, INFINITY, -INFINITY, NAN, -NAN, 9.995, 0.00012345};
	EACH(i, formats) EACH(j, values) P(formats[i], values[j]);
	static const char *const longs[] = {"%Lf", "%Le", "%Lg", "%La", "%.3La", "%LA"};
	static const long double more[] = {0, 1, 0.1L, 3.14159265358979323846L, 1e4000L, INFINITY, -2.5L};
	EACH(i, longs) EACH(j, more) P(longs[i], more[j]);
}
TEST(snprintf_texts) {
	EACH(i, TEXTS) { P("%s", TEXTS[i]); P("%5s|", TEXTS[i]); P("%-5s|", TEXTS[i]); P("%.2s|", TEXTS[i]); P("%05s", TEXTS[i]); }
	P("%s", (char *)0); P("%.3s", (char *)0); P("%.6s", (char *)0); P("%10s", (char *)0); P("%ls", (wchar_t *)0); P("%.0s", "abc"); P("%*s|", 6, "ab"); P("%*s|", -6, "ab"); P("%.*s", 1, "ab"); P("%.*s", -1, "ab"); P("%%"); P("%5%"); P("%c%c", 'a', 0); P("%5c|", 'x'); P("%-5c|", 'x');
}
TEST(snprintf_wide) { IN_BOTH { EACH(i, WIDE) { P("%ls", WIDE[i]); P("%.3ls", WIDE[i]); P("%5ls|", WIDE[i]); P("%S", WIDE[i]); } P("%lc", 'a'); P("%lc", 0xf1); P("%lc", 0x20ac); P("%C", 'a'); } }
TEST(snprintf_other) {
	P("%2$s %1$s", "a", "b"); P("%1$d %1$x", 10); P("%1$*2$d", 5, 6); P("%2$*1$s|", 5, "ab");
	errno = 0; { char to[99]; errno = ENOENT; snprintf(to, 99, "%m %5d", 3); puts(to); errno = 0; snprintf(to, 99, "%m"); puts(to); errno = 9999; snprintf(to, 99, "%m"); puts(to); }
	int n = -1; char to[20] = "zzzzzzzz"; printf("%d ", snprintf(to, 4, "abcdef%n", &n)); show(to); printf(" %d\n", n); printf("%d ", snprintf(to, 0, "abc")); show(to); printf("%d\n", snprintf(0, 0, "%d", 12345));
	P("%y"); P("%"); P("abc%"); P("%-"); P("%l"); P("%5"); P("%k %d", 1); P("%ld%y%d", 1l, 2); P("%hhhd", 5); P("%lllld", 5l); P("%#s", "a"); P("%.d", 0); P("%.-3d", 5); P("%0-5d|", 3); P("%2147483648d", 1); P("%.2147483648d", 1); P("%99999999999d", 1);
	P("\xff%d", 1); P("%d\xc3\xb1", 1);
}
TEST(asprintf) { char *to = 0; int n = asprintf(&to, "%d-%s-%f", 5, "abc", 1.5); printf("%d %s\n", n, to); free(to); }
TEST(dprintf) { fflush(stdout); printf("%d\n", dprintf(1, "%d %s\n", 5, "abc")); }
TEST(swprintf) { IN_BOTH { static const wchar_t *const formats[] = {L"%d", L"%5d|", L"%x", L"%s", L"%-9s|", L"%.2s", L"%05d"}; EACH(i, formats) { wchar_t to[60] = {0}; int n = i == 3 || i == 4 || i == 5 ? swprintf(to, 60, formats[i], "a\xc3\xb1" "b") : swprintf(to, 60, formats[i], 77); printf("%zu %d ", i, n); show_wide(to); puts(""); } wchar_t to[4] = {0}; printf("%d ", swprintf(to, 4, L"abcdef")); show_wide(to); printf(" %d ", swprintf(to, 4, L"%ls", L"x\xf1")); show_wide(to); wchar_t big[40]; printf(" %d ", swprintf(big, 40, L"%f %e %ls %lc %c", 1.5, 2.5, L"w", L'q', 'c')); show_wide(big); puts(""); } }
TEST(strfmon) { char to[99]; printf("%zd ", strfmon(to, 99, "%n|%i|%.1n|%=*8n|%(n|%!n", 1234.567, 1234.567, 0.05, 3.0, -5.0, 6.5)); puts(to); }
TEST(fprintf_streams) { char to[60] = ""; FILE *file = fmemopen(to, sizeof to, "w"); printf("%d ", fprintf(file, "%s", "hello")); printf("%d ", fputs("x", file) >= 0); printf("%d ", fputc(0x1ff, file)); printf("%zu ", fwrite("abcd", 2, 2, file)); printf("%zu ", fwrite("abcd", 0, 2, file)); printf("%ld\n", ftell(file)); fclose(file); show(to); }
TEST(puts_value) { printf(" %d\n", puts("abc") >= 0); printf(" %d\n", putchar(0x141)); printf("%d\n", fputs("", stdout) >= 0); }
TEST(perror) { errno = ENOENT; perror("abc"); errno = EINVAL; perror(""); errno = 0; perror(0); errno = 12345; perror("x"); }
