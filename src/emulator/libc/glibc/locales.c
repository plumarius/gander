#include "glibc.h"
#include <ctype.h>
#include <langinfo.h>

REAL(setlocale)
REAL(__nl_langinfo_l)

/*
 * Locales. There are no files for them here, so only the ones that need none exist. Inline code of glibc, also in libstdc++, reads the tables for letters from the struct.
 */
struct locale {
	struct __locale_struct own;
	char skipped[13 * sizeof(void *) - sizeof(struct __locale_struct)];
	const unsigned short *kinds;
	const int *lower, *upper;
	const char *names[13];
};
static struct locale plain, utf8;
static int32_t lower[384], upper[384];

static void fill_tables(void) {
	if (lower[128 + 'A']) return;
	for (int i = -128; i < 256; i++) {
		lower[128 + i] = i == -1 ? -1 : i < 0 ? i + 256 : i >= 'A' && i <= 'Z' ? i + 32 : i;
		upper[128 + i] = i == -1 ? -1 : i < 0 ? i + 256 : i >= 'a' && i <= 'z' ? i - 32 : i;
	}
}
static const int32_t *lower_at = lower + 128, *upper_at = upper + 128;
const int32_t **glibc___ctype_tolower_loc(void) { fill_tables(); return &lower_at; }
const int32_t **glibc___ctype_toupper_loc(void) { fill_tables(); return &upper_at; }
int glibc_tolower(int letter) { fill_tables(); return letter >= -128 && letter < 256 ? lower_at[letter] : letter; }
int glibc_toupper(int letter) { fill_tables(); return letter >= -128 && letter < 256 ? upper_at[letter] : letter; }

const unsigned short **__ctype_b_loc(void);
static struct locale *fill(struct locale *locale, struct __locale_struct own, const char *name) {
	fill_tables();
	*locale = (struct locale){.own = own, .kinds = *__ctype_b_loc(), .lower = lower_at, .upper = upper_at};
	for (int i = 0; i < 13; i++) locale->names[i] = name;
	return locale;
}
/* 0: "C". 1: the same with UTF-8. -1: it does not exist here. */
static int kind_of(const char *name) {
	if (!*name || !strcmp(name, "C") || !strcmp(name, "POSIX")) return 0;
	return !strcasecmp(name, "C.UTF-8") || !strcasecmp(name, "C.utf8") ? 1 : -1;
}
locale_t glibc_newlocale(int mask, const char *name, locale_t base) {
	int kind = kind_of(name);
	if (kind < 0) { errno = ENOENT; return 0; }
	if (!(mask & LC_CTYPE_MASK)) kind = base == (locale_t)&utf8;
	return (locale_t)(kind ? fill(&utf8, __c_dot_utf8_locale, "C.UTF-8") : fill(&plain, __c_locale, "C"));
}
ALSO(glibc___newlocale, glibc_newlocale)
locale_t glibc_duplocale(locale_t old) {
	return glibc_newlocale(LC_ALL_MASK, old == (locale_t)&utf8 || (old == LC_GLOBAL_LOCALE && !IS_ASCII) ? "C.UTF-8" : "C", 0);
}
ALSO(glibc___duplocale, glibc_duplocale)
void glibc_freelocale(locale_t locale) { (void)locale; }
ALSO(glibc___freelocale, glibc_freelocale)

/* In the order of the text that has them all. musl does not have the last ones. */
static const struct { int category; const char *title; } CATEGORIES[] = {
	{LC_CTYPE, "CTYPE"}, {LC_NUMERIC, "NUMERIC"}, {LC_TIME, "TIME"}, {LC_COLLATE, "COLLATE"}, {LC_MONETARY, "MONETARY"}, {LC_MESSAGES, "MESSAGES"},
	{7, "PAPER"}, {8, "NAME"}, {9, "ADDRESS"}, {10, "TELEPHONE"}, {11, "MEASUREMENT"}, {12, "IDENTIFICATION"},
};
char *glibc_setlocale(int category, const char *name) {
	static const char *names[13];
	static char mixed[400];
	if (category < 0 || category > 12) { errno = EINVAL; return 0; }
	if (!names[0]) for (int i = 0; i < 13; i++) names[i] = "C";
	if (name) {
		int kind = kind_of(name);
		if (kind < 0) return 0;
		if (category <= LC_ALL) __real_setlocale(category, kind ? "C.UTF-8" : "C");
		for (int i = 0; i < 13; i++) if (category == LC_ALL || i == category) names[i] = kind ? name : "C";
	}
	if (category != LC_ALL) return (char *)names[category];
	int is_same = 1, size = 0;
	for (int i = 0; i < 13; i++) is_same &= i == LC_ALL || !strcmp(names[i], names[0]);
	if (is_same) return (char *)names[0];
	for (size_t i = 0; i < COUNT(CATEGORIES); i++) size += snprintf(mixed + size, sizeof mixed - size, "%sLC_%s=%s", i ? ";" : "", CATEGORIES[i].title, names[CATEGORIES[i].category]);
	return mixed;
}

#define LAST_ITEM 0x31
char *glibc_nl_langinfo(nl_item item) {
	switch (item) {
	case CODESET: return IS_ASCII ? "ANSI_X3.4-1968" : "UTF-8";
	case D_T_FMT: return "%a %b %e %H:%M:%S %Y";
	case CRNCYSTR: return "-";
	case YESSTR: case NOSTR: case ERA: case ERA_D_FMT: case ERA_D_T_FMT: case ERA_T_FMT: case ALT_DIGITS: return "";
	default: return item < 0 || item >> 16 > LC_ALL || (item & 0xffff) > LAST_ITEM ? "" : __real___nl_langinfo_l(item, CURRENT_LOCALE);
	}
}
char *glibc_nl_langinfo_l(nl_item item, locale_t locale) { return item == CODESET && locale == (locale_t)&utf8 ? "UTF-8" : glibc_nl_langinfo(item); }
ALSO(glibc___nl_langinfo_l, glibc_nl_langinfo_l)
