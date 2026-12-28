#include "glibc.h"
#ifndef FNM_EXTMATCH
#define FNM_EXTMATCH 32
#endif
#include <fnmatch.h>
#include <regex.h>
#include <wchar.h>
#include <wctype.h>

REAL(regcomp)
REAL(regexec)
REAL(regfree)

/*
 * Regular expressions: `regmatch_t` has two `int`, and `re_nsub` is at another place.
 */
struct pattern { regex_t *real; size_t unused[5], groups; size_t flags; };
struct match { int start, end; };

/* In glibc, `a{,2}` is `a{0,2}`. */
static char *with_least(const char *text, int flags) {
	char *all = malloc(strlen(text) * 2 + 1), *to = all;
	if (!all) return 0;
	for (int is_set = 0; *text; text++) {
		if (*text == '\\' && text[1] && !is_set) *to++ = *text++;
		else if (*text == '[' && !is_set) { is_set = 1; if (text[1] == '^') *to++ = *text++; if (text[1] == ']') *to++ = *text++; }
		else if (*text == ']') is_set = 0;
		*to++ = *text;
		if (*text == '{' && text[1] == ',' && !is_set && flags & REG_EXTENDED) *to++ = '0';
	}
	*to = 0;
	return all;
}
/* Parts that musl and glibc read in another way: \` \' \d, a number of a group that is extended, two signs that repeat, or a choice with nothing. */
static int is_other(const char *text, int flags) {
	int is_extended = flags & REG_EXTENDED;
	char before = is_extended ? '(' : 0;
	for (; *text; text++) {
		if (*text == '[') {
			text += 1 + (text[1] == '^');
			if (*text) text++;
			while (*text && *text != ']') text++;
			if (!*text) return 1;
			before = 'a';
		} else if (*text == '\\') {
			if (!*++text || strchr("`'d", *text) || (is_extended && *text >= '1' && *text <= '9')) return 1;
			before = 'a';
		} else {
			int repeats = *text == '*' || (is_extended && strchr("+?{", *text)), is_start = before == '(' || before == '|';
			if (repeats && ((before && strchr("*+?}", before)) || is_start || (is_extended && before == ')'))) return 1;
			if (is_extended && strchr("|)", *text) && is_start) return 1;
			before = is_extended || *text == '*' ? *text : 'a';
		}
	}
	return 0;
}

int glibc_regcomp(struct pattern *pattern, const char *text, int flags) {
	regex_t *real = malloc(sizeof *real);
	if (!real) return REG_ESPACE;
	char *same = with_least(text, flags);
	if (!same) { free(real); return REG_ESPACE; }
	if (is_other(text, flags)) gander_note("regcomp: glibc reads some parts of this pattern in another way");
	int error = __real_regcomp(real, same, flags);
	free(same);
	*pattern = (struct pattern){.real = real, .groups = error ? 0 : real->re_nsub, .flags = flags};
	if (error) free(real), pattern->real = 0;
	return error;
}
int glibc_regexec(const struct pattern *pattern, const char *text, size_t count, struct match *matches, int flags) {
	if (pattern->flags & REG_NOSUB) count = 0;
	size_t used = count > pattern->groups + 1 ? pattern->groups + 1 : count;
	regmatch_t *found = used ? malloc(used * sizeof *found) : 0;
	if (used && !found) return REG_ESPACE;
	int error = __real_regexec(pattern->real, text, used, found, flags);
	for (size_t i = 0; !error && i < count; i++) matches[i] = i < used ? (struct match){found[i].rm_so, found[i].rm_eo} : (struct match){-1, -1};
	free(found);
	return error;
}
void glibc_regfree(struct pattern *pattern) {
	if (pattern->real) __real_regfree(pattern->real);
	free(pattern->real);
	pattern->real = 0;
}


/*
 * Names of files. With FNM_EXTMATCH, a pattern can have `*(a|b)`. The letters are numbers, because a text that is not in UTF-8 has bytes.
 */
struct part { const int *at, *end; };
#define HAS(flag) (flags & (flag))
static int fits(struct part pattern, struct part name, int flags, int is_start);

/* After the `)` of the `(` at `at`, or 0. */
static const int *after_list(const int *at, const int *end) {
	int depth = 0;
	for (; at < end; at++) {
		if (*at == '\\' && at + 1 < end) at++;
		else if (*at == '(') depth++;
		else if (*at == ')' && --depth == 0) return at + 1;
	}
	return 0;
}
/* If one of `a|b|c` is the whole name. */
static int fits_one(struct part list, struct part name, int flags, int is_start) {
	const int *start = list.at;
	int depth = 0;
	for (const int *at = list.at; at <= list.end; at++) {
		if (at == list.end || (*at == '|' && !depth)) {
			if (fits((struct part){start, at}, name, flags & ~FNM_LEADING_DIR, is_start)) return 1;
			start = at + 1;
		} else if (*at == '\\') at++;
		else if (*at == '(') depth++;
		else if (*at == ')') depth--;
	}
	return 0;
}
static int starts(struct part name, const int *at, int flags, int is_start) { return at == name.at ? is_start : HAS(FNM_PATHNAME) && at[-1] == '/'; }
static int fits_many(struct part list, struct part rest, struct part name, int flags, int is_start) {
	if (fits(rest, name, flags, is_start)) return 1;
	for (const int *at = name.at + 1; at <= name.end; at++) {
		if (fits_one(list, (struct part){name.at, at}, flags, is_start) && fits_many(list, rest, (struct part){at, name.end}, flags, starts(name, at, flags, is_start))) return 1;
	}
	return 0;
}
static int fits_list(int kind, struct part list, struct part rest, struct part name, int flags, int is_start) {
	if (kind == '*') return fits_many(list, rest, name, flags, is_start);
	if (kind == '?' && fits(rest, name, flags, is_start)) return 1;
	for (const int *at = name.at; at <= name.end; at++) {
		struct part one = {name.at, at}, more = {at, name.end};
		int next = starts(name, at, flags, is_start);
		if (kind == '!') {
			if (HAS(FNM_PATHNAME) && at > name.at && at[-1] == '/') return 0;
			if (HAS(FNM_PERIOD) && is_start && at > name.at && *name.at == '.') return 0;
		}
		if (fits_one(list, one, flags, is_start) == (kind == '!')) continue;
		if (kind == '+' ? fits_many(list, rest, more, flags, next) : fits(rest, more, flags, next)) return 1;
	}
	return 0;
}

static int in_class(const char *name, int letter) { wctype_t kind = wctype(name); return !kind ? -1 : iswctype(letter, kind) != 0; }
/* If the letter is in `[a-c]`. `at`: after the `[`, and then after the `]`. -1: it has no end, so the `[` is a letter. -2: nothing can be it. */
static int in_set(const int **from, const int *end, int letter, int flags) {
	const int *at = *from;
	int is_not = at < end && (*at == '!' || *at == '^'), is_in = 0, is_bad = 0;
	int other = HAS(FNM_CASEFOLD) ? (iswlower(letter) ? towupper(letter) : towlower(letter)) : letter;
	at += is_not;
	for (int is_first = 1;; is_first = 0) {
		if (at >= end) return -1;
		if (*at == ']' && !is_first) break;
		int low = *at++;
		if (low == '[' && at < end && (*at == ':' || *at == '.' || *at == '=')) {
			int kind = *at, size = 0;
			char name[32];
			const int *each = at + 1;
			while (each + 1 < end && !(*each == kind && each[1] == ']') && size < 31) name[size++] = *each++;
			name[size] = 0;
			if (each + 1 < end && *each == kind) {
				at = each + 2;
				if (kind == ':') {
					int found = in_class(name, letter);
					if (found < 0) is_bad = 1;
					if (found > 0 || (HAS(FNM_CASEFOLD) && in_class(name, other) > 0)) is_in = 1;
					continue;
				}
				if (size != 1) { is_bad = 1; continue; }
				is_in |= letter == name[0]; /* also with FNM_CASEFOLD, only the same letter */
				if (at < end && *at != '-') continue;
				low = name[0];
			}
		} else if (low == '\\' && !HAS(FNM_NOESCAPE)) {
			if (at >= end) return -1;
			low = *at++;
		}
		int high = low;
		if (at + 1 < end && *at == '-' && at[1] != ']') {
			high = *++at;
			at++;
			if (high == '\\' && !HAS(FNM_NOESCAPE) && at < end) high = *at++;
		}
		is_in |= (letter >= low && letter <= high) || (other >= low && other <= high);
	}
	*from = at + 1;
	return is_bad ? -2 : is_in != is_not;
}

static int fits(struct part pattern, struct part name, int flags, int is_start) {
	const int *at = name.at;
	for (const int *p = pattern.at; p < pattern.end; p++) {
		int is_dot = HAS(FNM_PERIOD) && is_start && at < name.end && *at == '.';
		if (HAS(FNM_EXTMATCH) && p + 1 < pattern.end && p[1] == '(' && strchr("?*+@!", *p)) {
			const int *rest = after_list(p + 1, pattern.end);
			if (rest) return fits_list(*p, (struct part){p + 2, rest - 1}, (struct part){rest, pattern.end}, (struct part){at, name.end}, flags, is_start);
		}
		if (*p == '*') {
			if (is_dot) return 0;
			while (p + 1 < pattern.end && p[1] == '*' && !(HAS(FNM_EXTMATCH) && p + 2 < pattern.end && p[2] == '(')) p++;
			for (;; at++) {
				if (fits((struct part){p + 1, pattern.end}, (struct part){at, name.end}, flags, at == name.at && is_start)) return 1;
				if (at >= name.end || (HAS(FNM_PATHNAME) && *at == '/')) return 0;
			}
		}
		if (at >= name.end) return 0;
		int letter = *at, wanted = *p, is_same = 0;
		if (wanted == '?' || wanted == '[') {
			const int *after = p + 1;
			int is_in = wanted == '?' ? 1 : in_set(&after, pattern.end, letter, flags);
			if (is_in == -1) is_same = letter == '[';
			else {
				if (is_in <= 0 || is_dot || (HAS(FNM_PATHNAME) && letter == '/')) return 0;
				is_same = 1;
				if (wanted == '[') p = after - 1;
			}
		} else {
			if (wanted == '\\' && !HAS(FNM_NOESCAPE)) {
				if (++p >= pattern.end) return 0;
				wanted = *p;
			}
			is_same = HAS(FNM_CASEFOLD) ? towlower(wanted) == towlower(letter) : wanted == letter;
		}
		if (!is_same) return 0;
		at++;
		is_start = HAS(FNM_PATHNAME) && letter == '/';
	}
	return at == name.end || (HAS(FNM_LEADING_DIR) && *at == '/');
}

/* The letters of a text, or its bytes. A byte over 127 is no letter of Unicode. */
#define NO_LETTER 0x40000000
static int *letters_of(const char *text, int is_wide, size_t *count) {
	int *letters = malloc((strlen(text) + 1) * sizeof *letters);
	*count = 0;
	while (*text) {
		int size = is_wide ? mbtowc(&letters[*count], text, MB_LEN_MAX) : (letters[*count] = *(const unsigned char *)text, letters[*count] |= letters[*count] > 127 ? NO_LETTER : 0, 1);
		if (size < 0) { free(letters); return 0; }
		text += size;
		++*count;
	}
	return letters;
}
int glibc_fnmatch(const char *pattern, const char *name, int flags) {
	size_t size, length;
	int *letters = letters_of(pattern, !IS_ASCII, &size), *others = letters_of(name, !IS_ASCII, &length);
	if (!letters || !others) {
		free(letters);
		free(others);
		letters = letters_of(pattern, 0, &size);
		others = letters_of(name, 0, &length);
	}
	int found = fits((struct part){letters, letters + size}, (struct part){others, others + length}, flags, 1);
	free(letters);
	free(others);
	return found ? 0 : FNM_NOMATCH;
}
