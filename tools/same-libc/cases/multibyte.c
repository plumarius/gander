#include "cases.h"
#include <uchar.h>

#define ERROR (errno ? strerrorname_np(errno) : "-")
static const char *const BYTES[] = {"", "a", "abc", "\xc3\xb1", "a\xc3\xb1z", "\xe2\x82\xac", "\xf0\x9f\x98\x80", "\xff", "\x80", "a\xff", "\xc3", "\xc3z", "\xe2\x82", "\xc0\x80", "\xed\xa0\x80", "\xf4\x90\x80\x80", "\xf5\x80\x80\x80"};
static const wchar_t LETTERS[] = {0, 'a', 0x7f, 0x80, 0xf1, 0xff, 0x100, 0x7ff, 0x800, 0x20ac, 0xd800, 0xdf80, 0xdfff, 0xffff, 0x1f600, 0x10ffff, 0x110000, 0x7fffffff, -1};
static const wchar_t *const WORDS[] = {L"", L"abc", L"a\xf1z", L"\x20ac", L"\x1f600", (const wchar_t[]){'a', 0xd800, 0}, (const wchar_t[]){'a', 0xdf80, 0}, (const wchar_t[]){0x110000, 0}};

TEST(mbstowcs) { IN_BOTH EACH(i, BYTES) for (int size = 0; size < 9; size += 2) { wchar_t to[9] = {9, 9, 9, 9, 9, 9, 9, 9}; errno = 0; long n = mbstowcs(size ? to : 0, BYTES[i], size); printf("%zu %d %ld %s ", i, size, n, ERROR); if (n >= 0) show_wide(to); puts(""); } }
TEST(mbtowc) { IN_BOTH EACH(i, BYTES) for (int size = 0; size < 5; size++) { wchar_t to = 9; errno = 0; int n = mbtowc(&to, BYTES[i], size); printf("%zu %d %d %s %x\n", i, size, n, ERROR, n >= 0 ? to : 0); } }
TEST(mblen) { IN_BOTH EACH(i, BYTES) for (int size = 0; size < 5; size++) { errno = 0; int n = mblen(BYTES[i], size); printf("%zu %d %d %s\n", i, size, n, ERROR); } }
TEST(mbrtowc) { IN_BOTH EACH(i, BYTES) for (int size = 0; size < 5; size++) { wchar_t to = 9; mbstate_t state = {0}; errno = 0; long n = mbrtowc(&to, BYTES[i], size, &state); printf("%zu %d %ld %s %x %d\n", i, size, n, ERROR, n >= 0 ? to : 0, n == -1 || mbsinit(&state) != 0); } }
TEST(mbrtowc_by_bytes) { IN_BOTH EACH(i, BYTES) { mbstate_t state = {0}; for (const char *at = BYTES[i]; *at; at++) { wchar_t to = 9; long n = mbrtowc(&to, at, 1, &state); printf("%zu %ld %x\n", i, n, n >= 0 ? to : 0); if (n == -1) break; } } }
TEST(mbrlen) { IN_BOTH EACH(i, BYTES) for (int size = 0; size < 5; size++) { mbstate_t state = {0}; errno = 0; long n = mbrlen(BYTES[i], size, &state); printf("%zu %d %ld %s\n", i, size, n, ERROR); } }
TEST(mbsrtowcs) { IN_BOTH EACH(i, BYTES) for (int size = 0; size < 9; size += 2) { wchar_t to[9] = {0}; const char *from = BYTES[i]; mbstate_t state = {0}; errno = 0; long n = mbsrtowcs(size ? to : 0, &from, size, &state); printf("%zu %d %ld %s %ld ", i, size, n, ERROR, from ? from - BYTES[i] : -1L); show_wide(to); puts(""); } }
TEST(mbsnrtowcs) { IN_BOTH EACH(i, BYTES) for (int size = 0; size < 5; size++) { wchar_t to[9] = {0}; const char *from = BYTES[i]; mbstate_t state = {0}; errno = 0; long n = mbsnrtowcs(to, &from, size, 8, &state); printf("%zu %d %ld %s %ld ", i, size, n, ERROR, from ? from - BYTES[i] : -1L); show_wide(to); puts(""); } }
TEST(wctomb) { IN_BOTH EACH(i, LETTERS) { char to[16] = {0}; errno = 0; int n = wctomb(to, LETTERS[i]); printf("%x %d %s ", LETTERS[i], n, ERROR); show_bytes(to, n > 0 ? n : 0); puts(""); } }
TEST(wcrtomb) { IN_BOTH EACH(i, LETTERS) { char to[16] = {0}; mbstate_t state = {0}; errno = 0; long n = wcrtomb(to, LETTERS[i], &state); printf("%x %ld %s ", LETTERS[i], n, ERROR); show_bytes(to, n > 0 ? n : 0); puts(""); } }
TEST(wcstombs) { IN_BOTH EACH(i, WORDS) for (int size = 0; size < 9; size += 2) { char to[16] = {0}; errno = 0; long n = wcstombs(size ? to : 0, WORDS[i], size); printf("%zu %d %ld %s ", i, size, n, ERROR); if (n >= 0) show_bytes(to, 9); puts(""); } }
TEST(wcsrtombs) { IN_BOTH EACH(i, WORDS) for (int size = 0; size < 9; size += 2) { char to[16] = {0}; const wchar_t *from = WORDS[i]; mbstate_t state = {0}; errno = 0; long n = wcsrtombs(size ? to : 0, &from, size, &state); printf("%zu %d %ld %s %ld ", i, size, n, ERROR, from ? from - WORDS[i] : -1L); show_bytes(to, 9); puts(""); } }
TEST(wcsnrtombs) { IN_BOTH EACH(i, WORDS) for (int size = 0; size < 4; size++) { char to[16] = {0}; const wchar_t *from = WORDS[i]; mbstate_t state = {0}; errno = 0; long n = wcsnrtombs(to, &from, size, 9, &state); printf("%zu %d %ld %s %ld ", i, size, n, ERROR, from ? from - WORDS[i] : -1L); show_bytes(to, 9); puts(""); } }
TEST(btowc) { IN_BOTH for (int i = -1; i < 256; i++) printf("%d %x\n", i, btowc(i)); }
TEST(wctob) { IN_BOTH { for (int i = -1; i < 256; i++) printf("%x %d\n", i, wctob(i)); EACH(i, LETTERS) printf("%x %d\n", LETTERS[i], wctob(LETTERS[i])); } }
TEST(mbrtoc32) { IN_BOTH EACH(i, BYTES) for (int size = 0; size < 5; size++) { char32_t to = 9; mbstate_t state = {0}; errno = 0; long n = mbrtoc32(&to, BYTES[i], size, &state); printf("%zu %d %ld %s %x\n", i, size, n, ERROR, n >= 0 ? to : 0); } }
TEST(mbrtoc16) { IN_BOTH EACH(i, BYTES) { mbstate_t state = {0}; const char *at = BYTES[i]; for (int k = 0; k < 4; k++) { char16_t to = 9; long n = mbrtoc16(&to, at, strlen(at) + 1, &state); printf("%zu %ld %x\n", i, n, n >= 0 || n == -3 ? to : 0); if (n == 0 || n == -1 || n == -2) break; if (n > 0) at += n; } } }
TEST(c32rtomb) { IN_BOTH EACH(i, LETTERS) { char to[16] = {0}; mbstate_t state = {0}; long n = c32rtomb(to, LETTERS[i], &state); printf("%x %ld ", LETTERS[i], n); show_bytes(to, n > 0 ? n : 0); puts(""); } }
TEST(__ctype_get_mb_cur_max) { IN_BOTH printf("%zu\n", MB_CUR_MAX); }
