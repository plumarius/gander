/*
 * `printf` and what writes texts, for programs for Windows: `long` has 4 bytes, `%I64d` is a number of 8, and each argument has 8 bytes of the list.
 * What reads or writes letters of UTF-16 is not here, except `%ls`. They are made from what the manuals of Microsoft say.
 */
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define FUNCTION(type, name) __attribute__((ms_abi)) type windows_##name

/* Where the text goes: a file, or memory. `size`: how long all of it is, also what has no room. */
struct output { FILE *file; char *at; size_t room, size; };

static void put(struct output *to, const char *text, size_t size) {
	if (to->file) fwrite(text, 1, size, to->file);
	else for (size_t i = 0; i < size && to->size + i < to->room; i++) to->at[to->size + i] = text[i];
	to->size += size;
}

static void fill(struct output *to, int count) {
	while (count-- > 0) put(to, " ", 1);
}

/* A letter of UTF-16 as UTF-8, which is what a terminal shows. */
static int encode(char *to, const uint16_t **from) {
	uint32_t letter = *(*from)++;
	if (letter >> 10 == 0x36 && **from >> 10 == 0x37) letter = 0x10000 + ((letter & 0x3ff) << 10) + (*(*from)++ & 0x3ff);
	if (letter < 0x80) return to[0] = letter, 1;
	int more = letter < 0x800 ? 1 : letter < 0x10000 ? 2 : 3;
	for (int i = more; i; i--, letter >>= 6) to[i] = 0x80 | (letter & 0x3f);
	to[0] = (0xff00 >> (more + 1)) | letter;
	return more + 1;
}

enum kind { NORMAL, CHAR, SHORT, WIDE, HUGE };

static enum kind read_size(const char **at) {
	const char *text = *at;
	if (!strncmp(text, "I64", 3)) return *at += 3, HUGE;
	if (!strncmp(text, "I32", 3)) return *at += 3, NORMAL;
	if (!strncmp(text, "hh", 2)) return *at += 2, CHAR;
	if (!strncmp(text, "ll", 2)) return *at += 2, HUGE;
	if (*text && strchr("Ijzt", *text)) return ++*at, HUGE;
	if (*text == 'h') return ++*at, SHORT;
	if (*text == 'l' || *text == 'w') return ++*at, WIDE;
	if (*text == 'L') ++*at;
	return NORMAL;
}

static int64_t with_sign(uint64_t value, enum kind size) {
	return size == CHAR ? (int8_t)value : size == SHORT ? (int16_t)value : size == HUGE ? (int64_t)value : (int32_t)value;
}
static uint64_t without_sign(uint64_t value, enum kind size) {
	return size == CHAR ? (uint8_t)value : size == SHORT ? (uint16_t)value : size == HUGE ? value : (uint32_t)value;
}

/* The digits of a width or a precision. `strtol` would change the `errno` of the program. */
static int read_count(const char **at) {
	unsigned count = 0;
	for (; **at >= '0' && **at <= '9'; ++*at) count = count * 10 + **at - '0';
	return count;
}

/* Text of the program, of which `most` letters count at most. null: it is of UTF-16. */
static void put_text(struct output *to, const char *text, const uint16_t *letters, size_t most, int width, int is_left) {
	size_t size = 0;
	char encoded[4];
	if (text) size = strnlen(text, most);
	else for (const uint16_t *at = letters; size < most && *at;) {
		int next = encode(encoded, &at);
		if (size + next > most) break;
		size += next;
	}
	int empty = width > 0 && (size_t)width > size ? width - size : 0;
	if (!is_left) fill(to, empty);
	if (text) put(to, text, size);
	else for (size_t done = 0; done < size;) {
		int next = encode(encoded, &letters);
		put(to, encoded, next);
		done += next;
	}
	if (is_left) fill(to, empty);
}

/* -1: a format that these functions do not take, such as `%n`. */
static int print(struct output *to, const char *format, const uint64_t *arguments) {
	size_t before = to->size;
	while (*format) {
		size_t plain = strcspn(format, "%");
		put(to, format, plain);
		format += plain;
		if (!*format) break;
		if (*++format == '%') {
			put(to, format++, 1);
			continue;
		}
		char flags[8] = "", made[512], spec[32];
		for (size_t used = 0; *format && strchr("-+ #0", *format); format++) if (!strchr(flags, *format)) flags[used++] = *format, flags[used] = 0;
		int width = 0, precision = -1;
		if (*format == '*') width = (int)*arguments++, format++;
		else width = read_count(&format);
		if (width < 0) strcat(flags, "-"), width = -width;
		if (*format == '.') {
			if (*++format == '*') precision = (int)*arguments++, format++;
			else precision = read_count(&format);
		}
		enum kind size = read_size(&format);
		char what = *format++;
		int is_left = !!strchr(flags, '-');
		if (what == 's' || what == 'S') {
			int is_wide = size == WIDE || (what == 'S' && size != SHORT);
			uint64_t text = *arguments++;
			put_text(to, text ? is_wide ? 0 : (const char *)text : "(null)", (const uint16_t *)text, precision < 0 ? (size_t)-1 : precision, width, is_left);
			continue;
		}
		if (what == 'c' || what == 'C') {
			char letter = *arguments++;
			if (!is_left) fill(to, width - 1);
			put(to, &letter, 1);
			if (is_left) fill(to, width - 1);
			continue;
		}
		int length;
		if (what == 'p') length = snprintf(made, sizeof made, "%016llX", (unsigned long long)*arguments++), what = 0;
		else if (what && strchr("di", what)) length = 'D';
		else if (what && strchr("uoxX", what)) length = 'U';
		else if (what && strchr("fFeEgGaA", what)) length = 'F';
		else return -1;
		if (!what) {
			put_text(to, made, 0, length, width, is_left);
			continue;
		}
		snprintf(spec, sizeof spec, "%%%s*.*%s%c", flags, length == 'F' ? "" : "ll", what);
		uint64_t value = *arguments++;
		double real;
		memcpy(&real, &value, sizeof real);
#define MAKE(at, room) (length == 'F' ? snprintf(at, room, spec, width, precision, real) \
	: snprintf(at, room, spec, width, precision, length == 'D' ? (unsigned long long)with_sign(value, size) : (unsigned long long)without_sign(value, size)))
		int needed = MAKE(made, sizeof made);
		if (needed < 0) return -1; // longer than a number can say
		if (needed < (int)sizeof made) put(to, made, needed);
		else {
			char *more = malloc(needed + 1);
			if (!more) return -1;
			MAKE(more, needed + 1);
			put(to, more, needed);
			free(more);
		}
	}
	return to->size - before;
}

/* What happens when the text has no room. OLD: the memory gets no zero at its end, as with `_snprintf`. STANDARD: the result is how long all the text is, as C says. */
enum ending { CUT, OLD, STANDARD };
static int print_to(char *at, size_t room, const char *format, const void *arguments, enum ending ending) {
	struct output to = {.at = at, .room = at ? room : 0};
	int size = print(&to, format, arguments);
	if (!at || size < 0) return size;
	if ((size_t)size < room) return at[size] = 0, size;
	if (ending == OLD) return (size_t)size == room ? size : -1;
	if (room) at[room - 1] = 0;
	return ending == STANDARD ? size : -1;
}
static int print_file(FILE *file, const char *format, const void *arguments) {
	struct output to = {.file = file};
	return print(&to, format, arguments);
}
#define TRUNCATE ((size_t)-1)
/* With `_s`: the text has to fit, with its zero. `most`: how many letters the program wants. */
static int print_checked(char *at, size_t room, size_t most, const char *format, const void *arguments) {
	int has_limit = most < room, size = print_to(at, has_limit ? most + 1 : room, format, arguments, STANDARD);
	if (size < 0 || (size_t)size < room && (!has_limit || (size_t)size <= most)) return size;
	if (!has_limit && most != TRUNCATE && room) *at = 0; // in the other cases, the part that fits stays
	return -1;
}

/* All the programs of the Visual Studio of today call these. The first argument says how the older functions were different. */
enum { IS_OLD = 1, IS_STANDARD = 2 };
FUNCTION(int, __stdio_common_vfprintf)(uint64_t options, FILE *file, const char *format, void *locale, void *arguments) { return print_file(file, format, arguments); }
FUNCTION(int, __stdio_common_vfprintf_s)(uint64_t options, FILE *file, const char *format, void *locale, void *arguments) { return print_file(file, format, arguments); }
FUNCTION(int, __stdio_common_vsprintf)(uint64_t options, char *at, size_t room, const char *format, void *locale, void *arguments) {
	return print_to(at, room, format, arguments, options & IS_OLD ? OLD : options & IS_STANDARD ? STANDARD : CUT);
}
FUNCTION(int, __stdio_common_vsprintf_s)(uint64_t options, char *at, size_t room, const char *format, void *locale, void *arguments) { return print_checked(at, room, room, format, arguments); }
FUNCTION(int, __stdio_common_vsnprintf_s)(uint64_t options, char *at, size_t room, size_t most, const char *format, void *locale, void *arguments) { return print_checked(at, room, most, format, arguments); }

FUNCTION(int, vprintf)(const char *format, void *arguments) { return print_file(stdout, format, arguments); }
FUNCTION(int, vfprintf)(FILE *file, const char *format, void *arguments) { return print_file(file, format, arguments); }
FUNCTION(int, vsprintf)(char *at, const char *format, void *arguments) { return print_to(at, (size_t)-1 >> 1, format, arguments, STANDARD); }
FUNCTION(int, _vsnprintf)(char *at, size_t room, const char *format, void *arguments) { return print_to(at, room, format, arguments, OLD); }

#define WITH_LIST(call) __builtin_ms_va_list list; __builtin_ms_va_start(list, format); int size = call; __builtin_ms_va_end(list); return size;
FUNCTION(int, printf)(const char *format, ...) { WITH_LIST(print_file(stdout, format, list)) }
FUNCTION(int, fprintf)(FILE *file, const char *format, ...) { WITH_LIST(print_file(file, format, list)) }
FUNCTION(int, sprintf)(char *at, const char *format, ...) { WITH_LIST(print_to(at, (size_t)-1 >> 1, format, list, STANDARD)) }
FUNCTION(int, _snprintf)(char *at, size_t room, const char *format, ...) { WITH_LIST(print_to(at, room, format, list, OLD)) }

/* The files of the terminal. The program only gives their address to the other functions. */
FUNCTION(FILE *, __acrt_iob_func)(unsigned number) { return number == 0 ? stdin : number == 1 ? stdout : stderr; }
FUNCTION(int, puts)(const char *text) { return puts(text); }
FUNCTION(int, putchar)(int letter) { return putchar(letter); }
FUNCTION(int, fputs)(const char *text, FILE *file) { return fputs(text, file); }
FUNCTION(int, fputc)(int letter, FILE *file) { return fputc(letter, file); }
FUNCTION(int, putc)(int letter, FILE *file) { return fputc(letter, file); }
FUNCTION(size_t, fwrite)(const void *from, size_t size, size_t count, FILE *file) { return fwrite(from, size, count, file); }
FUNCTION(int, fflush)(FILE *file) { return fflush(file); }
FUNCTION(char *, fgets)(char *to, int size, FILE *file) { return fgets(to, size, file); }
FUNCTION(int, getchar)(void) { return getchar(); }
FUNCTION(int, fgetc)(FILE *file) { return fgetc(file); }
FUNCTION(int, getc)(FILE *file) { return fgetc(file); }
