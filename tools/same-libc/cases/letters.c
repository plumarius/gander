#include "cases.h"
#include <ctype.h>
#include <wctype.h>

/* The numbers that it accepts, as 41-5a. */
#define RANGES(first, last, call) do { \
	long start = -9; \
	for (long c = first; c <= (last) + 1L; c++) { \
		int is = c <= (last) && (call); \
		if (is && start == -9) start = c; \
		if (!is && start != -9) { printf("%lx-%lx\n", start, c - 1); start = -9; } \
	} } while (0)
#define LETTERS(name) TEST(name) { IN_BOTH RANGES(-1, 255, name(c)); }
LETTERS(isalnum) LETTERS(isalpha) LETTERS(isblank) LETTERS(iscntrl) LETTERS(isdigit) LETTERS(isgraph) LETTERS(islower)
LETTERS(isprint) LETTERS(ispunct) LETTERS(isspace) LETTERS(isupper) LETTERS(isxdigit) LETTERS(isascii)
TEST(__ctype_b_loc) { IN_BOTH for (int i = -128; i < 256; i++) printf("%d %04x\n", i, (*__ctype_b_loc())[i]); }
TEST(tolower) { IN_BOTH for (int i = -128; i < 300; i++) if (tolower(i) != i) printf("%d %d\n", i, tolower(i)); }
TEST(toupper) { IN_BOTH for (int i = -128; i < 300; i++) if (toupper(i) != i) printf("%d %d\n", i, toupper(i)); }
TEST(__ctype_tolower_loc) { for (int i = -128; i < 256; i++) printf("%d %d\n", i, (*__ctype_tolower_loc())[i]); }
TEST(__ctype_toupper_loc) { for (int i = -128; i < 256; i++) printf("%d %d\n", i, (*__ctype_toupper_loc())[i]); }

/* The first ones, and a few of other alphabets. */
static const wint_t FAR[] = {0x100, 0x101, 0x130, 0x131, 0x17f, 0x391, 0x3b1, 0x3c2, 0x410, 0x430, 0x5d0, 0x627, 0x660, 0x905, 0x1e9e, 0x2000, 0x2003, 0x200b, 0x2028, 0x2160, 0x20ac, 0x2264, 0x3000, 0x3042, 0x4e2d, 0xac00, 0xd800, 0xe000, 0xfeff, 0xff21, 0xfffd, 0xffff, 0x10400, 0x1f600, 0x10ffff, 0x110000, 0x7fffffff};
#define WIDE_LETTERS(name) TEST(name) { IN_BOTH { RANGES(-1, 255, name(c)); EACH(i, FAR) if (name(FAR[i])) printf("%x\n", FAR[i]); } }
WIDE_LETTERS(iswalnum) WIDE_LETTERS(iswalpha) WIDE_LETTERS(iswblank) WIDE_LETTERS(iswcntrl) WIDE_LETTERS(iswdigit) WIDE_LETTERS(iswgraph) WIDE_LETTERS(iswlower)
WIDE_LETTERS(iswprint) WIDE_LETTERS(iswpunct) WIDE_LETTERS(iswspace) WIDE_LETTERS(iswupper) WIDE_LETTERS(iswxdigit)
#define WIDE_CHANGE(name) TEST(name) { IN_BOTH { for (int i = -1; i < 256; i++) if (name(i) != i) printf("%x %x\n", i, name(i)); EACH(i, FAR) if (name(FAR[i]) != FAR[i]) printf("%x %x\n", FAR[i], name(FAR[i])); } }
WIDE_CHANGE(towlower) WIDE_CHANGE(towupper)
static const char *const CLASSES[] = {"alnum", "alpha", "blank", "cntrl", "digit", "graph", "lower", "print", "punct", "space", "upper", "xdigit"};
TEST(iswctype) { IN_BOTH EACH(k, CLASSES) { wctype_t kind = wctype(CLASSES[k]); printf("%s %d\n", CLASSES[k], kind != 0); RANGES(0, 255, iswctype(c, kind)); } printf("%d\n", wctype("other") == 0); }
TEST(towctrans) { IN_BOTH for (int i = 0; i < 256; i++) printf("%x %x\n", towctrans(i, wctrans("tolower")), towctrans(i, wctrans("toupper"))); }
TEST(wcwidth) { IN_BOTH { for (int i = 0; i < 256; i++) printf("%x %d\n", i, wcwidth(i)); EACH(i, FAR) if (FAR[i] != 0x1f600) printf("%x %d\n", FAR[i], wcwidth(FAR[i])); } }
TEST(wcswidth) { IN_BOTH EACH(i, WIDE) printf("%zu %d %d\n", i, wcswidth(WIDE[i], 100), wcswidth(WIDE[i], 1)); }
