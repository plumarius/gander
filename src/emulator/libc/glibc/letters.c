/*
 * Letters and texts of several bytes. In the locale "C", glibc only knows ASCII: no other number is a letter, and no other byte is a part of a text.
 * musl takes the letters of Unicode in all locales, and keeps the other bytes as U+DF80 to U+DFFF.
 */
#include "glibc.h"
#include <uchar.h>
#include <wchar.h>
#include <wctype.h>

#define IN_ASCII(name) REAL(name) int glibc_##name(wint_t letter) { return IS_ASCII && letter > 127 ? 0 : __real_##name(letter); }
IN_ASCII(iswalnum) IN_ASCII(iswalpha) IN_ASCII(iswcntrl) IN_ASCII(iswgraph) IN_ASCII(iswprint) IN_ASCII(iswpunct) IN_ASCII(iswupper)
/* In UTF-8, glibc has three lowercase letters more, and U+0085 is no space. */
REAL(iswlower)
REAL(iswspace)
int glibc_iswlower(wint_t letter) { return IS_ASCII && letter > 127 ? 0 : letter == 0xaa || letter == 0xba || letter == 0xdf || __real_iswlower(letter); }
int glibc_iswspace(wint_t letter) { return (IS_ASCII && letter > 127) || letter == 0x85 ? 0 : __real_iswspace(letter); }
int glibc_iswblank(wint_t letter) {
	if (letter < 128 || IS_ASCII) return letter == ' ' || letter == '\t';
	return letter == 0x1680 || (letter >= 0x2000 && letter <= 0x200a && letter != 0x2007) || letter == 0x205f || letter == 0x3000;
}
REAL(iswctype)
int glibc_iswctype(wint_t letter, wctype_t kind) {
	if (kind == wctype("blank")) return glibc_iswblank(letter);
	if (kind == wctype("lower")) return glibc_iswlower(letter);
	if (kind == wctype("space")) return glibc_iswspace(letter);
	return IS_ASCII && letter > 127 ? 0 : __real_iswctype(letter, kind);
}
REAL(towlower)
REAL(towupper)
wint_t glibc_towlower(wint_t letter) { return IS_ASCII && letter > 127 ? letter : __real_towlower(letter); }
wint_t glibc_towupper(wint_t letter) { return (IS_ASCII && letter > 127) || letter == 0xdf ? letter : __real_towupper(letter); }
REAL(wcwidth)
int glibc_wcwidth(wchar_t letter) { return (IS_ASCII && letter > 126) || letter == 0x2028 || letter == 0x2029 || (letter >= 0xd800 && letter < 0xe000) || (unsigned)letter > 0x10ffff ? -1 : __real_wcwidth(letter); }
/* musl adds -1 when it does not know one. */
int glibc_wcswidth(const wchar_t *text, size_t count) {
	int all = 0;
	for (; count && *text; count--, text++) {
		int width = glibc_wcwidth(*text);
		if (width < 0) return -1;
		all += width;
	}
	return all;
}

size_t glibc___ctype_get_mb_cur_max(void) { return IS_ASCII ? 1 : 6; }

static size_t fail(void) { errno = EILSEQ; return -1; }
/* A letter that has not ended yet: how many bytes are left, and its bits. glibc also takes letters over U+10FFFF, when they have four bytes. */
struct part { unsigned left, bits; };
size_t glibc_mbrtowc(wchar_t *to, const char *from, size_t size, mbstate_t *state) {
	static struct part own;
	struct part *kept = state ? (struct part *)state : &own, now = *kept, *part = &now; /* after an error, it stays as it was */
	const unsigned char *at = (const unsigned char *)from;
	if (!from) return part->left ? fail() : 0;
	if (!size) return -2;
	size_t used = 0;
	if (!part->left) {
		unsigned first = at[used++];
		if (first > 127) {
			if (IS_ASCII || first < 0xc2 || first > 0xf7) return fail();
			part->left = first < 0xe0 ? 1 : first < 0xf0 ? 2 : 3;
			/* The lowest bits say how many bytes it has: of 3 or 4, not all the values are right. */
			part->bits = first & (0x3f >> part->left);
			if (part->left > 1) part->bits |= 0x80000000 >> (part->left - 2);
		} else {
			if (to) *to = first;
			return first != 0;
		}
	}
	for (; part->left; used++) {
		if (used == size) { *kept = now; return -2; }
		unsigned next = at[used], mark = part->bits & 0xc0000000, bits = part->bits & 0x3fffffff;
		if ((next & 0xc0) != 0x80 || (mark == 0x80000000 && !bits && next < 0xa0) || (mark == 0x40000000 && !bits && next < 0x90)) return fail();
		part->bits = bits << 6 | (next & 0x3f);
		part->left--;
	}
	if (part->bits >= 0xd800 && part->bits < 0xe000) return fail();
	if (to) *to = part->bits;
	*kept = (struct part){0};
	return used;
}
ALSO(glibc___mbrtowc, glibc_mbrtowc)
size_t glibc_mbrlen(const char *from, size_t size, mbstate_t *state) {
	static mbstate_t own;
	return glibc_mbrtowc(0, from, size, state ? state : &own);
}
ALSO(glibc___mbrlen, glibc_mbrlen)
/* It keeps the part of a letter for the next call, but mblen does not. */
int glibc_mbtowc(wchar_t *to, const char *from, size_t size) {
	static mbstate_t state;
	if (!from) { memset(&state, 0, sizeof state); return 0; }
	if (!*from) { if (to) *to = 0; return 0; }
	size_t used = glibc_mbrtowc(to, from, size, &state);
	return used > size ? -1 : (int)used;
}
int glibc_mblen(const char *from, size_t size) {
	mbstate_t state = {0};
	size_t used = from && *from ? glibc_mbrtowc(0, from, size, &state) : 0;
	return used > size ? -1 : (int)used;
}
size_t glibc_mbsnrtowcs(wchar_t *to, const char **from, size_t bytes, size_t count, mbstate_t *state) {
	static mbstate_t own;
	const char *at = *from;
	size_t done = 0;
	while ((!to || done < count) && bytes) {
		wchar_t letter;
		size_t used = glibc_mbrtowc(&letter, at, bytes, state ? state : &own);
		if (used == (size_t)-1) { if (to) *from = at; return -1; }
		if (used == (size_t)-2) { at += bytes; break; }
		if (to) to[done] = letter;
		if (!letter) { at = 0; break; }
		at += used;
		bytes -= used;
		done++;
	}
	if (to) *from = at;
	return done;
}
size_t glibc_mbsrtowcs(wchar_t *to, const char **from, size_t count, mbstate_t *state) { return glibc_mbsnrtowcs(to, from, -1, count, state); }
size_t glibc_mbstowcs(wchar_t *to, const char *from, size_t count) {
	mbstate_t state = {0};
	return glibc_mbsnrtowcs(to, &from, -1, count, &state);
}
_Noreturn void __chk_fail(void);
size_t glibc___mbstowcs_chk(wchar_t *to, const char *from, size_t count, size_t size) { if (count > size) __chk_fail(); return glibc_mbstowcs(to, from, count); }
wint_t glibc_btowc(int byte) { return byte >= 0 && byte < 128 ? (wint_t)byte : WEOF; }
int glibc_wctob(wint_t letter) { return letter < 128 ? (int)letter : EOF; }

/* Up to six bytes, for numbers that Unicode does not have. */
size_t glibc_wcrtomb(char *to, wchar_t letter, mbstate_t *state) {
	unsigned value = letter;
	(void)state;
	if (!to) return 1;
	if (value < 128) { *to = value; return 1; }
	if (IS_ASCII || value > 0x7fffffff || (value >= 0xd800 && value < 0xe000)) return fail();
	int size = value < 0x800 ? 2 : value < 0x10000 ? 3 : value < 0x200000 ? 4 : value < 0x4000000 ? 5 : 6;
	for (int i = size - 1; i; i--, value >>= 6) to[i] = 0x80 | (value & 0x3f);
	to[0] = 0xff << (8 - size) | value;
	return size;
}
int glibc_wctomb(char *to, wchar_t letter) { return to ? glibc_wcrtomb(to, letter, 0) : 0; }
size_t glibc_c32rtomb(char *to, char32_t letter, mbstate_t *state) { return glibc_wcrtomb(to, letter, state); }
size_t glibc_wcsnrtombs(char *to, const wchar_t **from, size_t letters, size_t size, mbstate_t *state) {
	const wchar_t *at = *from;
	size_t done = 0;
	for (; letters; letters--, at++) {
		char bytes[6];
		size_t used = glibc_wcrtomb(bytes, *at, state);
		if (used == (size_t)-1) { if (to) *from = at; return -1; }
		if (to && done + used > size) break;
		if (to) memcpy(to + done, bytes, used);
		if (!*at) { if (to) *from = 0; return done; }
		done += used;
	}
	if (to) *from = at;
	return done;
}
size_t glibc_wcsrtombs(char *to, const wchar_t **from, size_t size, mbstate_t *state) { return glibc_wcsnrtombs(to, from, -1, size, state); }
size_t glibc_wcstombs(char *to, const wchar_t *from, size_t size) { return glibc_wcsnrtombs(to, &from, -1, size, 0); }
