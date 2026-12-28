/* What all the cases use. Each TEST calls one function of libc with many values and prints what it gives. */
#define _GNU_SOURCE
#include <errno.h>
#include <limits.h>
#include <locale.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#define TEST(name) void test_##name(void)
#define COUNT(list) (sizeof(list) / sizeof *(list))
#define EACH(i, list) for (size_t i = 0; i < COUNT(list); i++)
/* The same again with the letters of UTF-8. */
#define IN_BOTH for (int both = 0; both < 2; both++) if (setlocale(LC_ALL, both ? "C.UTF-8" : "C"), printf("-- %s\n", both ? "C.UTF-8" : "C"), 1)

/* Prints a text with its bytes that are not letters as \xff, or (null). */
static __attribute__((unused)) void show(const char *text) {
	if (!text) { printf("(null)"); return; }
	putchar('"');
	for (; *text; text++) {
		if (*text >= ' ' && *text <= '~') putchar(*text); else printf("\\x%02x", (unsigned char)*text);
	}
	putchar('"');
}
static __attribute__((unused)) void show_bytes(const void *bytes, size_t size) { for (size_t i = 0; i < size; i++) printf("%02x", ((const unsigned char *)bytes)[i]); }
static __attribute__((unused)) void show_wide(const wchar_t *text) {
	if (!text) { printf("(null)"); return; }
	for (; *text; text++) printf(*text >= ' ' && *text <= '~' ? "%c" : "<%x>", (unsigned)*text);
}
static __attribute__((unused)) int sign(int value) { return (value > 0) - (value < 0); }

static const char *const TEXTS[] = {"", "a", "abc", "abd", "ABC", "abcabc", "a b  c", " \t\nx", "file10", "file9", "file09", "a/b/c", "/", "//", "/a/", "a/", ".", "..", "\xc3\xb1" "and\xc3\xba", "\xff\xfe", "\x80", "long enough to use more than one register of a processor"};
static const wchar_t *const WIDE[] = {L"", L"a", L"abc", L"abd", L"ABC", L"abcabc", L"a b  c", L"\xf1", L"\x20ac" L"5", L"\x1f600", L"long enough to use more than one register"};
