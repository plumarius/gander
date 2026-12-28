/*
 * The options of a program. glibc moves the words that are not options to the end, only when it has to, and has its own messages. The program sees both.
 */
#include "glibc.h"
#include <getopt.h>
#include <unistd.h>

/* The words from `first` to `last` are not options, and the options after them have to go before. */
static int first, last;
/* The other letters of a word such as `-abc`. */
static const char *rest;
static enum { MOVE, STOP, GIVE } way;

static void turn(char **words, int from, int to) {
	for (to--; from < to; from++, to--) {
		char *word = words[from];
		words[from] = words[to];
		words[to] = word;
	}
}
/* The options from `last` to `optind` go before the words from `first` to `last`. */
static void move(char **words) {
	turn(words, first, last);
	turn(words, last, optind);
	turn(words, first, optind);
	first += optind - last;
	last = optind;
}
static int is_option(const char *word) { return word[0] == '-' && word[1]; }

struct question { int count; char **words; const char *shorts; const struct option *longs; int *index; int is_only; };
#define SAY(...) do { if (is_loud) fprintf(stderr, __VA_ARGS__); } while (0)

/* `mark`: "--" or "-". -1: it is not one, and can have short options. */
static int take_long(const struct question *ask, const char *mark, int is_loud, int missing) {
	const struct option *found = 0, *longs = ask->longs;
	const char *program = ask->words[0], *text = rest, *equals = strchrnul(text, '=');
	size_t size = equals - text;
	int is_many = 0;
	for (const struct option *each = longs; each->name; each++) {
		if (strncmp(each->name, text, size)) continue;
		if (strlen(each->name) == size) { found = each; is_many = 0; break; }
		if (!found) found = each;
		else if (ask->is_only || found->has_arg != each->has_arg || found->flag != each->flag || found->val != each->val) is_many = 1;
	}
	if (is_many) {
		SAY("%s: option '%s%s' is ambiguous; possibilities:", program, mark, text);
		for (const struct option *each = longs; each->name; each++) if (!strncmp(each->name, text, size)) SAY(" '%s%s'", mark, each->name);
		SAY("\n");
	} else if (!found) {
		if (ask->is_only && ask->words[optind][1] != '-' && strchr(ask->shorts, *text)) return -1;
		SAY("%s: unrecognized option '%s%s'\n", program, mark, text);
	}
	rest = 0;
	optind++;
	if (is_many || !found) { optopt = 0; return '?'; }
	if (*equals && !found->has_arg) {
		SAY("%s: option '%s%s' doesn't allow an argument\n", program, mark, found->name);
		optopt = found->val;
		return '?';
	}
	if (*equals) optarg = (char *)equals + 1;
	else if (found->has_arg == required_argument) {
		if (optind >= ask->count) {
			SAY("%s: option '%s%s' requires an argument\n", program, mark, found->name);
			optopt = found->val;
			return missing;
		}
		optarg = ask->words[optind++];
	}
	if (ask->index) *ask->index = found - longs;
	if (!found->flag) return found->val;
	*found->flag = found->val;
	return 0;
}

static int next_option(struct question ask) {
	char **words = ask.words;
	optarg = 0;
	if (ask.count < 1) return -1;
	if (optind == 0 || !first) {
		if (optind == 0) optind = 1;
		first = last = optind;
		rest = 0;
		way = *ask.shorts == '-' ? GIVE : *ask.shorts == '+' || getenv("POSIXLY_CORRECT") ? STOP : MOVE;
	}
	if (*ask.shorts == '-' || *ask.shorts == '+') ask.shorts++;
	int is_quiet = *ask.shorts == ':', is_loud = opterr && !is_quiet, missing = is_quiet ? ':' : '?';

	if (!rest || !*rest) {
		if (last > optind) last = optind;
		if (first > optind) first = optind;
		if (way == MOVE) {
			if (first != last && last != optind) move(words);
			else if (last != optind) first = optind;
			while (optind < ask.count && !is_option(words[optind])) optind++;
			last = optind;
		}
		if (optind < ask.count && !strcmp(words[optind], "--")) {
			optind++;
			if (first != last && last != optind) move(words);
			else if (first == last) first = optind;
			last = optind = ask.count;
		}
		if (optind >= ask.count) {
			if (first != last) optind = first;
			return -1;
		}
		if (!is_option(words[optind])) {
			if (way == STOP) return -1;
			optarg = words[optind++];
			return 1;
		}
		if (ask.longs && words[optind][1] == '-') {
			rest = words[optind] + 2;
			return take_long(&ask, "--", is_loud, missing);
		}
		rest = words[optind] + 1;
		if (ask.longs && ask.is_only && (rest[1] || !strchr(ask.shorts, *rest))) {
			int found = take_long(&ask, "-", is_loud, missing);
			if (found != -1) return found;
		}
	}

	char letter = *rest++;
	const char *known = letter == ':' || letter == ';' ? 0 : strchr(ask.shorts, letter);
	if (!*rest) optind++;
	if (!known) {
		SAY("%s: invalid option -- '%c'\n", words[0], letter);
		optopt = letter;
		return '?';
	}
	if (known[1] != ':') return letter;
	if (*rest) optarg = (char *)rest, optind++;
	else if (known[2] != ':') {
		if (optind >= ask.count) {
			SAY("%s: option requires an argument -- '%c'\n", words[0], letter);
			optopt = letter;
			letter = missing;
		} else optarg = words[optind++];
	}
	rest = 0;
	return letter;
}

int glibc_getopt(int count, char *const *words, const char *shorts) { return next_option((struct question){count, (char **)words, shorts, 0, 0, 0}); }
int glibc_getopt_long(int count, char *const *words, const char *shorts, const struct option *longs, int *index) { return next_option((struct question){count, (char **)words, shorts, longs, index, 0}); }
int glibc_getopt_long_only(int count, char *const *words, const char *shorts, const struct option *longs, int *index) { return next_option((struct question){count, (char **)words, shorts, longs, index, 1}); }

/* The value of a name that nobody knows is the whole text. */
int glibc_getsubopt(char **at, char *const *names, char **value) {
	char *text = *at, *end = strchrnul(text, ','), *equals = memchr(text, '=', end - text);
	*at = *end ? end + 1 : end;
	*end = 0;
	size_t size = (equals ? equals : end) - text;
	for (int i = 0; names[i]; i++) {
		if (strncmp(names[i], text, size) || names[i][size]) continue;
		*value = equals ? equals + 1 : 0;
		return i;
	}
	*value = text;
	return -1;
}
