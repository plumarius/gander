#include "cases.h"
#include <inttypes.h>
#include <math.h>

#define ERROR (errno ? strerrorname_np(errno) : "-")
static const char *const NUMBERS[] = {"", " ", "0", "12", " 12", "\t\n\v12", "+12", "-12", "--12", "+-12", "+ 12", "12abc", "abc", "0x", "0x1f", "0X1F", "0xg", "-0x10", "010", "08", "0b101", "0B11", "0b", "0b2", "0o17", "zz", "7fffffff", "2147483647", "2147483648", "-2147483648", "-2147483649", "4294967295", "4294967296", "9223372036854775807", "9223372036854775808", "-9223372036854775808", "-9223372036854775809", "18446744073709551615", "18446744073709551616", "-1", "-18446744073709551615", "99999999999999999999999", "1,000", "1_000", "1.5", "0x1.8p1"};
static const int BASES[] = {0, 2, 8, 10, 16, 36, 1, 37, -1};
#define INTEGER(name, type, format) TEST(name) { extern type name(const char *, char **, int); EACH(i, NUMBERS) EACH(j, BASES) { char *end = (char *)NUMBERS[i]; errno = 0; type value = name(NUMBERS[i], &end, BASES[j]); printf("%s %d " format " %s %ld\n", NUMBERS[i], BASES[j], value, ERROR, end - NUMBERS[i]); } }
INTEGER(strtol, long, "%ld") INTEGER(strtoul, unsigned long, "%lu") INTEGER(strtoll, long long, "%lld") INTEGER(strtoull, unsigned long long, "%llu")
INTEGER(strtoimax, intmax_t, "%ld") INTEGER(strtoumax, uintmax_t, "%lu") INTEGER(__isoc23_strtol, long, "%ld") INTEGER(__isoc23_strtoul, unsigned long, "%lu")
INTEGER(__isoc23_strtoll, long long, "%lld") INTEGER(__isoc23_strtoull, unsigned long long, "%llu") INTEGER(__isoc23_strtoimax, intmax_t, "%ld") INTEGER(__isoc23_strtoumax, uintmax_t, "%lu")
TEST(wcstol) { EACH(i, NUMBERS) EACH(j, BASES) { wchar_t wide[60], *end; swprintf(wide, 60, L"%s", NUMBERS[i]); end = wide; errno = 0; long value = wcstol(wide, &end, BASES[j]); printf("%s %d %ld %s %ld ", NUMBERS[i], BASES[j], value, ERROR, end - wide); errno = 0; printf("%lu\n", wcstoul(wide, 0, BASES[j])); } }
TEST(atoi) { EACH(i, NUMBERS) printf("%s %d %ld %lld\n", NUMBERS[i], atoi(NUMBERS[i]), atol(NUMBERS[i]), atoll(NUMBERS[i])); }

static const char *const FLOATS[] = {"", "0", "-0", "1", "1.5", ".5", "5.", ".", "+1.5", "1e3", "1e", "1e+", "1E-3", "1e400", "-1e400", "1e-400", "4.9e-324", "2.2250738585072014e-308", "1.7976931348623157e308", "1.7976931348623159e308", "3.4028236e38", "1e-46", "0x", "0x1", "0x1p3", "0x1.8p-1", "0x.8", "0xp1", "0x1p", "0x1p-1075", "0x1p99999", "inf", "INF", "-inf", "infinity", "infinit", "nan", "-nan", "NAN(123)", "nan(", "nan(0x7)", "nan(abc)", "nan()", "0.1", "0.30000000000000004", "123456789012345678901234567890", "1.5abc", "  2.5", "1,5", "9007199254740993", "0.000000000000000000000000000000000001", "1e5000", "0x1.fffffffffffff8p0"};
#define FLOAT(name, type, bytes) TEST(name) { extern type name(const char *, char **); EACH(i, FLOATS) { char *end; union { type value; unsigned char all[16]; } is = {.all = {0}}; errno = 0; is.value = name(FLOATS[i], &end); printf("%s ", FLOATS[i]); show_bytes(is.all, bytes); printf(" %s %ld\n", ERROR, end - FLOATS[i]); } }
FLOAT(strtod, double, 8) FLOAT(strtof, float, 4) FLOAT(strtold, long double, 10)
TEST(atof) { EACH(i, FLOATS) printf("%a\n", atof(FLOATS[i])); }
TEST(wcstod) { EACH(i, FLOATS) { wchar_t wide[60], *end; swprintf(wide, 60, L"%s", FLOATS[i]); errno = 0; double value = wcstod(wide, &end); printf("%s %a %s %ld\n", FLOATS[i], value, ERROR, end - wide); } }
static const double VALUES[] = {0, -0.0, 1, 1.5, 0.1, 123.456, -9.999, 1e10, 1e-5, 1e100, 1e-300, INFINITY, -INFINITY, NAN, 0.5, 2.5, 99.95};
TEST(ecvt) { EACH(i, VALUES) for (int n = 0; n < 20; n += 6) { int point = -9, minus = -9; char *text = ecvt(VALUES[i], n, &point, &minus); printf("%g %d %s %d %d\n", VALUES[i], n, text, point, minus != 0); } }
TEST(fcvt) { EACH(i, VALUES) if (fabs(VALUES[i]) < 1e50 || isnan(VALUES[i])) for (int n = 0; n < 9; n += 3) { int point = -9, minus = -9; char *text = fcvt(VALUES[i], n, &point, &minus); printf("%g %d %s %d %d\n", VALUES[i], n, text, point, minus != 0); } }
TEST(gcvt) { EACH(i, VALUES) for (int n = 1; n < 18; n += 5) { char to[60]; puts(gcvt(VALUES[i], n, to)); } }
TEST(div) { div_t a = div(-7, 2); ldiv_t b = ldiv(7, -2); lldiv_t c = lldiv(-9, -4); imaxdiv_t d = imaxdiv(9, 4); printf("%d %d %ld %ld %lld %lld %ld %ld\n", a.quot, a.rem, b.quot, b.rem, c.quot, c.rem, d.quot, d.rem); }
TEST(ffs) { for (int i = 0; i < 32; i += 3) printf("%d %d %d\n", ffs(1u << i), ffsl(5l << i), ffsll(0)); }
