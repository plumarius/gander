#include "cases.h"
#include <libgen.h>
#include <unistd.h>
#undef basename
char *__xpg_basename(char *);

#define PAIRS EACH(i, TEXTS) EACH(j, TEXTS)
#define COMPARE(name) TEST(name) { PAIRS printf("%zu %zu %d\n", i, j, sign(name(TEXTS[i], TEXTS[j]))); }
#define COMPARE_SOME(name) TEST(name) { PAIRS for (int n = 0; n < 5; n++) printf("%zu %zu %d %d\n", i, j, n, sign(name(TEXTS[i], TEXTS[j], n))); }
#define PLACE(name) TEST(name) { PAIRS { const char *found = name(TEXTS[i], TEXTS[j]); printf("%zu %zu %ld\n", i, j, found ? found - TEXTS[i] : -1L); } }
#define NUMBER(name) TEST(name) { PAIRS printf("%zu %zu %zu\n", i, j, name(TEXTS[i], TEXTS[j])); }
#define LETTER(name) TEST(name) { static const int letters[] = {0, 'a', 'c', '/', ' ', 0xff, 0x80, -1, 256 + 'a'}; EACH(i, TEXTS) EACH(j, letters) { const char *found = name(TEXTS[i], letters[j]); printf("%zu %d %ld\n", i, letters[j], found ? found - TEXTS[i] : -1L); } }
COMPARE(strcmp) COMPARE(strcasecmp) COMPARE(strcoll) COMPARE(strverscmp) COMPARE_SOME(strncmp) COMPARE_SOME(strncasecmp)
/* Many programs print what these give, and it is a difference of two letters in both. */
TEST(strcmp_value) { printf("%d %d %d\n", strcmp("a", "c"), strcmp("c", "a"), strcmp("a", "")); }
TEST(memcmp_value) { printf("%d %d %d\n", memcmp("a", "c", 1), memcmp("c", "a", 1), memcmp("abcdefghijk", "abcdefghija", 11)); }
TEST(strcasecmp_value) { printf("%d %d %d\n", strcasecmp("a", "C"), strcasecmp("C", "a"), strncasecmp("x", "", 1)); }
TEST(strcoll_value) { printf("%d %d %d\n", strcoll("a", "c"), strcoll("c", "a"), strverscmp("file9", "file10")); }
PLACE(strstr) PLACE(strcasestr) PLACE(strpbrk) NUMBER(strcspn) NUMBER(strspn) LETTER(strchr) LETTER(strrchr) LETTER(strchrnul)
TEST(strlen) { EACH(i, TEXTS) printf("%zu %zu\n", strlen(TEXTS[i]), strnlen(TEXTS[i], 3)); }
TEST(memchr) { EACH(i, TEXTS) for (int n = 0; n < 6; n++) { size_t size = strlen(TEXTS[i]) < (size_t)n ? strlen(TEXTS[i]) : (size_t)n; const char *a = memchr(TEXTS[i], 'b', size), *b = memrchr(TEXTS[i], 'a', size); printf("%ld %ld\n", a ? a - TEXTS[i] : -1L, b ? b - TEXTS[i] : -1L); } }
TEST(memmem) { PAIRS { const char *found = memmem(TEXTS[i], strlen(TEXTS[i]), TEXTS[j], strlen(TEXTS[j])); printf("%ld\n", found ? found - TEXTS[i] : -1L); } }
TEST(strncpy) { EACH(i, TEXTS) for (int n = 0; n < 8; n += 3) { char to[80]; memset(to, 'z', sizeof to); char *end = stpncpy(to, TEXTS[i], n); printf("%ld ", end - to); show_bytes(to, 10); puts(""); } }
TEST(strlcpy) { EACH(i, TEXTS) for (int n = 0; n < 8; n += 3) { char to[80]; memset(to, 'z', sizeof to); size_t a = strlcpy(to, TEXTS[i], n); to[9] = 0; size_t b = strlcat(to, TEXTS[i], 12); printf("%zu %zu ", a, b); show_bytes(to, 12); puts(""); } }
TEST(strncat) { EACH(i, TEXTS) for (int n = 0; n < 8; n += 3) { char to[80] = "<>"; strncat(to, TEXTS[i], n); show(to); puts(""); } }
TEST(memccpy) { char to[20]; memset(to, 'z', 20); char *a = memccpy(to, "hello world", 'o', 11); printf("%ld ", a - to); show_bytes(to, 12); printf(" %d\n", memccpy(to, "abc", 'x', 3) == 0); }
TEST(mempcpy) { char to[20]; printf("%ld\n", (char *)mempcpy(to, "abc", 3) - to); }
TEST(strsep) { static const char *const by[] = {"", " ", "/", ", ", "ab"}; EACH(i, TEXTS) EACH(j, by) { char copy[80], *at = copy, *part; strcpy(copy, TEXTS[i]); while ((part = strsep(&at, by[j]))) show(part); puts(""); } printf("%d\n", strsep(&(char *){0}, "a") == 0); }
TEST(strtok_r) { static const char *const by[] = {"", " ", "/", ", ", "ab"}; EACH(i, TEXTS) EACH(j, by) { char copy[80], *at = 0; strcpy(copy, TEXTS[i]); for (char *part = strtok_r(copy, by[j], &at); part; part = strtok_r(0, by[j], &at)) show(part); puts(""); } }
TEST(strtok) { char copy[] = "a, b,,c"; for (char *part = strtok(copy, ", "); part; part = strtok(0, ", ")) show(part); printf("%d\n", strtok(0, ",") == 0); }
TEST(strxfrm) { EACH(i, TEXTS) { char to[80] = "zzzz"; size_t n = strxfrm(to, TEXTS[i], sizeof to); printf("%zu ", n); show(to); printf(" %zu\n", strxfrm(0, TEXTS[i], 0)); } }
TEST(__xpg_basename) { EACH(i, TEXTS) { char copy[80]; strcpy(copy, TEXTS[i]); show(__xpg_basename(copy)); puts(""); } show(__xpg_basename(0)); }
TEST(basename) { EACH(i, TEXTS) { extern char *basename(const char *); show(basename(TEXTS[i])); puts(""); } }
TEST(dirname) { static const char *const more[] = {"/a//b", "a//b//", "//a", "///", "/a/b/"}; EACH(i, TEXTS) { char copy[80]; strcpy(copy, TEXTS[i]); show(dirname(copy)); puts(""); } EACH(i, more) { char copy[80]; strcpy(copy, more[i]); show(dirname(copy)); puts(""); } show(dirname(0)); }
TEST(strdup) { EACH(i, TEXTS) { char *a = strdup(TEXTS[i]), *b = strndup(TEXTS[i], 3); show(a); show(b); puts(""); free(a); free(b); } }
TEST(swab) { char to[8] = "zzzzzzz"; swab("abcdef", to, 5); show(to); swab("abcdef", to, 6); show(to); swab("abcdef", to, -1); show(to); }
TEST(a64l) { static const long numbers[] = {0, 1, 63, 64, 123456789, 0x7fffffff, -1}; EACH(i, numbers) show(l64a(numbers[i])); EACH(i, TEXTS) printf("%ld\n", a64l(TEXTS[i])); }

#define WIDE_PAIRS EACH(i, WIDE) EACH(j, WIDE)
TEST(wcscmp) { WIDE_PAIRS printf("%d %d %d %d\n", sign(wcscmp(WIDE[i], WIDE[j])), sign(wcscoll(WIDE[i], WIDE[j])), sign(wcsncmp(WIDE[i], WIDE[j], 2)), sign(wmemcmp(WIDE[i], WIDE[j], 1))); wchar_t low[] = {-5, 0}; printf("%d\n", sign(wcscmp(low, L"a"))); }
TEST(wcscasecmp) { IN_BOTH WIDE_PAIRS printf("%d %d\n", sign(wcscasecmp(WIDE[i], WIDE[j])), sign(wcsncasecmp(WIDE[i], WIDE[j], 2))); }
TEST(wcsstr) { WIDE_PAIRS { wchar_t *found = wcsstr(WIDE[i], WIDE[j]); printf("%ld %zu %zu\n", found ? found - WIDE[i] : -1L, wcsspn(WIDE[i], WIDE[j]), wcscspn(WIDE[i], WIDE[j])); } }
TEST(wcschr) { EACH(i, WIDE) { wchar_t *a = wcschr(WIDE[i], 'b'), *b = wcsrchr(WIDE[i], 'b'); printf("%zu %ld %ld\n", wcslen(WIDE[i]), a ? a - WIDE[i] : -1L, b ? b - WIDE[i] : -1L); } }
TEST(wcstok) { wchar_t copy[] = L"a, b,,c", *at; for (wchar_t *part = wcstok(copy, L", ", &at); part; part = wcstok(0, L", ", &at)) show_wide(part); }
TEST(wcsncpy) { EACH(i, WIDE) { wchar_t to[8]; wmemset(to, 'z', 8); wcsncpy(to, WIDE[i], 5); to[7] = 0; show_wide(to); printf(" %x\n", to[4]); } }
TEST(wcsxfrm) { EACH(i, WIDE) { wchar_t to[50] = {0}; size_t n = wcsxfrm(to, WIDE[i], 50); printf("%zu ", n); show_wide(to); puts(""); } }
