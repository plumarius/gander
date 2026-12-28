/* Numbers in texts. */
#include "glibc.h"
#include <ctype.h>
#include <inttypes.h>
#include <math.h>
#include <wchar.h>
#include <wctype.h>

/* musl also writes `errno` when there is no number. In glibc, only a wrong base is an error. */
static int is_base(int base) { return base == 0 || (base > 1 && base <= 36); }
#define KEEP(name, type, letter) \
	REAL(name) \
	type glibc_##name(const letter *text, letter **end, int base) { \
		int before = errno; \
		type value = __real_##name(text, end, base); \
		if (!value && errno == EINVAL && is_base(base)) errno = before; \
		return value; \
	}
KEEP(strtol, long, char) KEEP(strtoul, unsigned long, char) KEEP(strtoll, long long, char) KEEP(strtoull, unsigned long long, char) KEEP(strtoimax, intmax_t, char) KEEP(strtoumax, uintmax_t, char)
KEEP(wcstol, long, wchar_t) KEEP(wcstoul, unsigned long, wchar_t) KEEP(wcstoll, long long, wchar_t) KEEP(wcstoull, unsigned long long, wchar_t) KEEP(wcstoimax, intmax_t, wchar_t) KEEP(wcstoumax, uintmax_t, wchar_t)

/* Since C23, `0b101` is a number. */
#define C23(suffix, letter, convert, convertUnsigned, isSpace) \
	/* 0: it is not one. `end`: after its last digit. */ \
	static int read_binary##suffix(const letter *text, letter **end, int base, int *is_minus, unsigned long *value) { \
		if (base != 0 && base != 2) return 0; \
		while (isSpace(*text)) text++; \
		*is_minus = *text == '-'; \
		if (*text == '-' || *text == '+') text++; \
		if (text[0] != '0' || (text[1] | 32) != 'b' || (text[2] != '0' && text[2] != '1')) return 0; \
		*value = convertUnsigned(text + 2, end, 2); \
		return 1; \
	} \
	long glibc___isoc23_##convert(const letter *text, letter **end, int base) { \
		int is_minus; \
		unsigned long value; \
		letter *after; \
		if (!read_binary##suffix(text, &after, base, &is_minus, &value)) return convert(text, end, base); \
		if (end) *end = after; \
		if (value > (unsigned long)LONG_MAX + is_minus) { errno = ERANGE; return is_minus ? LONG_MIN : LONG_MAX; } \
		return is_minus ? -value : value; \
	} \
	unsigned long glibc___isoc23_##convertUnsigned(const letter *text, letter **end, int base) { \
		int is_minus; \
		unsigned long value; \
		letter *after; \
		if (!read_binary##suffix(text, &after, base, &is_minus, &value)) return convertUnsigned(text, end, base); \
		if (end) *end = after; \
		return is_minus ? -value : value; \
	}
C23(, char, strtol, strtoul, isspace)
C23(_wide, wchar_t, wcstol, wcstoul, iswspace)
ALSO(glibc___isoc23_strtoimax, glibc___isoc23_strtol) ALSO(glibc___isoc23_strtoumax, glibc___isoc23_strtoul)
ALSO(glibc___isoc23_wcstoimax, glibc___isoc23_wcstol) ALSO(glibc___isoc23_wcstoumax, glibc___isoc23_wcstoul)
long long glibc___isoc23_strtoll(const char *text, char **end, int base) { return glibc___isoc23_strtol(text, end, base); }
unsigned long long glibc___isoc23_strtoull(const char *text, char **end, int base) { return glibc___isoc23_strtoul(text, end, base); }
long long glibc___isoc23_wcstoll(const wchar_t *text, wchar_t **end, int base) { return glibc___isoc23_wcstol(text, end, base); }
unsigned long long glibc___isoc23_wcstoull(const wchar_t *text, wchar_t **end, int base) { return glibc___isoc23_wcstoul(text, end, base); }

/* "-nan" keeps its sign, and "nan(0x7)" its number. */
static int has_minus(const char *text) { while (isspace(*text)) text++; return *text == '-'; }
static unsigned long payload_of(const char *text) {
	const char *open = strchr(text, '(');
	char *end;
	unsigned long value = open ? strtoull(open + 1, &end, 0) : 0;
	return open && *end == ')' ? value : 0;
}
static double with_payload(double value, unsigned long payload) { union { double value; unsigned long bits; } is = {value}; is.bits |= payload & 0x7ffffffffffff; return is.value; }
static float with_payloadf(float value, unsigned long payload) { union { float value; unsigned bits; } is = {value}; is.bits |= payload & 0x3fffff; return is.value; }
static long double with_payloadl(long double value, unsigned long payload) { union { long double value; unsigned long bits; } is = {value}; is.bits |= payload & 0x3fffffffffffffff; return is.value; }
#define is_hex(text) ({ __auto_type at = text; while (*at && *at <= ' ') at++; if (*at == '-' || *at == '+') at++; at[0] == '0' && (at[1] | 32) == 'x'; })
#define FLOAT(name, type, add, letter, minus, payload) \
	REAL(name) \
	type glibc_##name(const letter *text, letter **end) { \
		int before = errno; \
		type value = __real_##name(text, end); \
		if (errno == EINVAL) errno = before; \
		if (value && !isnormal(value) && isfinite(value) && !is_hex(text)) errno = ERANGE; /* no short decimal number is exactly one of these */ \
		if (!isnan(value)) return value; \
		value = add(value, payload); \
		return minus ? -value : value; \
	}
FLOAT(strtod, double, with_payload, char, has_minus(text), payload_of(text))
FLOAT(strtof, float, with_payloadf, char, has_minus(text), payload_of(text))
FLOAT(strtold, long double, with_payloadl, char, has_minus(text), payload_of(text))
static int has_wide_minus(const wchar_t *text) { while (iswspace(*text)) text++; return *text == '-'; }
FLOAT(wcstod, double, with_payload, wchar_t, has_wide_minus(text), 0)
FLOAT(wcstof, float, with_payloadf, wchar_t, has_wide_minus(text), 0)
FLOAT(wcstold, long double, with_payloadl, wchar_t, has_wide_minus(text), 0)
double glibc_atof(const char *text) { return glibc_strtod(text, 0); }

static char *not_finite(double value, int *point, int *is_minus, char *to) {
	*is_minus = signbit(value) != 0;
	*point = 0;
	return strcpy(to, isnan(value) ? "nan" : "inf");
}
char *glibc_fcvt(double value, int count, int *point, int *is_minus) {
	static char text[400];
	if (!isfinite(value)) return not_finite(value, point, is_minus, text);
	*is_minus = signbit(value) != 0;
	value = fabs(value);
	if (count < 0) count = 0;
	char all[400];
	snprintf(all, sizeof all, "%.*f", count, value);
	char *dot = strchrnul(all, '.');
	*point = dot - all;
	if (*dot) memmove(dot, dot + 1, strlen(dot));
	if (all[0] == '0' && value && count) { /* the digits start after the point */
		size_t zeros = strspn(all, "0");
		*point = 1 - (int)zeros;
		if (!all[zeros]) *point = -count;
		strcpy(text, all + zeros);
		return text;
	}
	return strcpy(text, all);
}

/* It moves the point with multiplications of `double`, so the last digits of 17 are the ones that those leave. */
char *glibc_ecvt(double value, int count, int *point, int *is_minus) {
	static char text[40];
	if (!isfinite(value)) {
		*point = count < 1;
		*is_minus = 0;
		snprintf(text, sizeof text, "%s", count < 1 ? "" : isnan(value) ? "nan" : value < 0 ? "-inf" : "inf");
		return text;
	}
	double all = fabs(value), by = 1;
	int moved = 0;
	if (all && all < 1) {
		do by *= 10, moved--; while (all * by < 1);
		all *= by;
	} else if (all >= 10) {
		do by *= 10, moved++; while (all >= by * 10);
		all /= by;
	}
	*is_minus = signbit(value) != 0;
	if (count < 1) { *text = 0; *point = moved + 1; return text; }
	strcpy(text, glibc_fcvt(all, (count > 17 ? 17 : count) - 1, point, &(int){0}));
	*point += moved;
	return text;
}

/* The number has 32 bits, and no sign. */
REAL(a64l)
long glibc_a64l(const char *text) { return (unsigned)__real_a64l(text); }
int glibc_rpmatch(const char *answer) { return *answer == 'y' || *answer == 'Y' ? 1 : *answer == 'n' || *answer == 'N' ? 0 : -1; }
