/*
 * What a program for Windows asks about itself when its own C library starts: its name, its terminal, and its letters. As for a program of Linux, it has
 * no arguments and no environment, and its input and its output are a terminal. They are made from what the manuals of Microsoft say.
 */
#include "windows.h"
#include <errno.h>
#include <unistd.h>
#include <wctype.h>

#define FOLDER "C:\\"
#define PROGRAM FOLDER "program.exe"
static const wide *widen(const char *text, wide *to) {
	int i = 0;
	do to[i] = text[i]; while (text[i++]);
	return to;
}

struct start { uint32_t size; char rest[100]; };
FUNCTION(void, GetStartupInfoW)(struct start *to) { *to = (struct start){.size = sizeof *to}; }
ALSO(GetStartupInfoA, GetStartupInfoW)
FUNCTION(const char *, GetCommandLineA)(void) { return PROGRAM; }
FUNCTION(const wide *, GetCommandLineW)(void) {
	static wide line[sizeof PROGRAM];
	return widen(PROGRAM, line);
}
FUNCTION(const wide *, GetEnvironmentStringsW)(void) {
	static const wide nothing[2];
	return nothing;
}
FUNCTION(int, FreeEnvironmentStringsW)(void *at) { return 1; }

/* For a DLL alone, nobody knows the program that loads it. The one of gander has the name `program.exe`. */
static size_t tell_path(const void *library, char *to) {
	struct file *file = 0;
	for (size_t i = 0; library && i < gander_files.count; i++) if (gander_files.all[i].start == library) file = &gander_files.all[i];
	if (library && !file) return failed(NO_MODULE), 0;
	strcpy(to, !file ? PROGRAM : file->state == IS_HERE ? FOLDER : FOLDER "Windows\\System32\\");
	if (file) strncat(to, file->name, LONGEST_NAME - strlen(to));
	return strlen(to);
}
/* A path without room has no end, and its size is the one of the room. */
#define TELL_PATH(name, letter) \
	FUNCTION(uint32_t, name)(const void *library, letter *to, uint32_t room) { \
		char path[LONGEST_NAME + 1]; \
		size_t size = tell_path(library, path); \
		if (!size) return 0; \
		for (size_t i = 0; i <= size && i < room; i++) to[i] = i == room - 1 ? 0 : path[i]; \
		return size < room ? size : (failed(NO_ROOM), room); \
	}
TELL_PATH(GetModuleFileNameA, char) TELL_PATH(GetModuleFileNameW, wide)

/* The three files of the terminal, as numbers that no real address has. */
#define FIRST_FILE 0x50
static int number_of(void *file) { return (uintptr_t)file >= FIRST_FILE && (uintptr_t)file < FIRST_FILE + 12 ? ((uintptr_t)file - FIRST_FILE) / 4 : -1; }
FUNCTION(void *, GetStdHandle)(uint32_t which) {
	uint32_t number = -10 - which; // -10 is the input, and then the output and the errors
	return number < 3 ? (void *)(uintptr_t)(FIRST_FILE + number * 4) : (failed(BAD_HANDLE), (void *)-1);
}
FUNCTION(uint32_t, GetFileType)(void *file) {
	enum { TERMINAL = 2 };
	return number_of(file) < 0 ? (uintptr_t)gander_unknown() : (LAST_ERROR = 0, TERMINAL);
}
FUNCTION(int, WriteFile)(void *file, const void *from, uint32_t size, uint32_t *written, void *later) {
	int number = number_of(file);
	if (number < 1 || later) return (uintptr_t)gander_unknown();
	ssize_t done = write(number, from, size);
	if (written) *written = done < 0 ? 0 : done;
	return done < 0 ? failed(NO_POINTER), 0 : 1;
}
/* It is not a console of Windows, so the program writes its texts with `WriteFile`. */
FUNCTION(int, GetConsoleMode)(void *file, void *to) { return failed(BAD_HANDLE), 0; }
ALSO(GetConsoleScreenBufferInfo, GetConsoleMode)
FUNCTION(void *, SetUnhandledExceptionFilter)(void *filter) {
	static void *last;
	void *before = last;
	return last = filter, before;
}

/*
 * Letters. The code page of this Windows is UTF-8, which is one that the user of a real one can choose.
 */
enum { UTF8 = 65001, STRICT = 8, STRICT_BACK = 0x80, UNKNOWN_LETTER = 0xfffd };
static int is_ours(uint32_t page) { return page <= 1 || page == 3 || page == UTF8; } // the first ones are names for the page of the system
FUNCTION(uint32_t, GetACP)(void) { return UTF8; }
/* The names of files are in the page of the system. */
FUNCTION(int, AreFileApisANSI)(void) { return 1; }
ALSO(GetOEMCP, GetACP) ALSO(GetConsoleOutputCP, GetACP) ALSO(GetConsoleCP, GetACP)
FUNCTION(int, IsValidCodePage)(uint32_t page) { return page == UTF8 || (uintptr_t)gander_unknown(); }
struct page { uint32_t longest; uint8_t unknown[2], first[12]; };
FUNCTION(int, GetCPInfo)(uint32_t page, struct page *to) {
	if (!is_ours(page)) return (uintptr_t)gander_unknown();
	return *to = (struct page){.longest = 4, .unknown = {'?'}}, 1;
}

/* The next letter of a text of UTF-8, or `UNKNOWN_LETTER`. It takes the bytes that could be its start. */
static uint32_t next_of_bytes(const uint8_t **at, const uint8_t *end, int *is_bad) {
	static const uint32_t smallest[] = {0, 0x80, 0x800, 0x10000};
	uint8_t first = *(*at)++;
	int more = first < 0x80 ? 0 : first >= 0xc2 && first < 0xe0 ? 1 : first >> 4 == 0xe ? 2 : first >= 0xf0 && first < 0xf5 ? 3 : -1;
	uint32_t letter = more > 0 ? first & (0x3f >> more) : first;
	for (int left = more; left > 0; left--) {
		int is_next = *at < end && **at >> 6 == 2;
		uint32_t longer = is_next ? letter << 6 | (**at & 0x3f) : 0;
		// The second byte can already say that no letter starts so.
		uint32_t low = longer << 6 * (left - 1), high = low | ((1 << 6 * (left - 1)) - 1);
		if (!is_next || high < smallest[more] || low > 0x10ffff || low >= 0xd800 && high < 0xe000) { more = -1; break; }
		letter = longer, ++*at;
	}
	return more < 0 ? *is_bad = 1, UNKNOWN_LETTER : letter;
}
/* The same for UTF-16. */
static uint32_t next_of_wide(const wide **at, const wide *end, int *is_bad) {
	uint32_t letter = *(*at)++;
	if (letter >> 11 != 0x1b) return letter;
	if (letter < 0xdc00 && *at < end && **at >> 10 == 0x37) return 0x10000 + ((letter & 0x3ff) << 10) + (*(*at)++ & 0x3ff);
	return *is_bad = 1, UNKNOWN_LETTER;
}
static int as_wide(uint32_t letter, wide *to) {
	if (letter < 0x10000) return to[0] = letter, 1;
	return to[0] = 0xd7c0 + (letter >> 10), to[1] = 0xdc00 | (letter & 0x3ff), 2;
}
static int as_bytes(uint32_t letter, char *to) {
	if (letter < 0x80) return to[0] = letter, 1;
	int more = letter < 0x800 ? 1 : letter < 0x10000 ? 2 : 3;
	for (int i = more; i; i--, letter >>= 6) to[i] = 0x80 | (letter & 0x3f);
	return to[0] = (0xff00 >> (more + 1)) | letter, more + 1;
}

/* `size`: -1 for a text that ends with a zero, which is then a part of the result. Without `room`, it only tells how much it needs. */
#define CONVERT(from, end, next, put, letter, strict) \
	int is_bad = 0, used = 0; \
	while (from < end) { \
		letter made[4]; \
		int count = put(next(&from, end, &is_bad), made); \
		if (is_bad && (flags & strict)) return failed(BAD_LETTERS), 0; \
		if (room && used + count > room) return failed(NO_ROOM), 0; \
		if (room) memcpy(to + used, made, count * sizeof *made); \
		used += count; \
	} \
	return used;
FUNCTION(int, MultiByteToWideChar)(uint32_t page, uint32_t flags, const uint8_t *from, int size, wide *to, int room) {
	if (!is_ours(page)) return (uintptr_t)gander_unknown();
	if (!from || !size || size < -1 || room < 0) return failed(BAD_PARAMETER), 0;
	const uint8_t *end = from + (size < 0 ? strlen((const char *)from) + 1 : size);
	CONVERT(from, end, next_of_bytes, as_wide, wide, STRICT)
}
static size_t length_of(const wide *text) {
	size_t size = 0;
	while (text[size]) size++;
	return size;
}
FUNCTION(int, WideCharToMultiByte)(uint32_t page, uint32_t flags, const wide *from, int size, char *to, int room, const char *other, int *used_other) {
	if (!is_ours(page)) return (uintptr_t)gander_unknown();
	if (!from || !size || size < -1 || room < 0 || other || used_other) return failed(BAD_PARAMETER), 0; // UTF-8 has all the letters
	const wide *end = from + (size < 0 ? length_of(from) + 1 : size);
	CONVERT(from, end, next_of_wide, as_bytes, char, STRICT_BACK)
}

/* What kind each letter is. musl knows the ones of Unicode. */
FUNCTION(int, GetStringTypeW)(uint32_t what, const wide *from, int size, uint16_t *to) {
	enum { KIND = 1, ANY = 0x200 };
	if (what != KIND) return (uintptr_t)gander_unknown();
	if (size < 0) size = length_of(from) + 1;
	for (int i = 0; i < size; i++) {
		wint_t at = from[i];
		int bits[] = {iswupper(at), iswlower(at), at >= '0' && at <= '9', iswspace(at), iswpunct(at), iswcntrl(at), iswblank(at), iswxdigit(at), iswalpha(at)};
		to[i] = ANY;
		for (int bit = 0; bit < 9; bit++) if (bits[bit]) to[i] |= 1 << bit;
	}
	return 1;
}
FUNCTION(int, LCMapStringW)(uint32_t language, uint32_t flags, const wide *from, int size, wide *to, int room) {
	enum { LOWER = 0x100, UPPER = 0x200, OF_LANGUAGE = 0x1000000 };
	uint32_t how = flags & ~OF_LANGUAGE;
	if (how != LOWER && how != UPPER) return (uintptr_t)gander_unknown();
	if (size < 0) size = length_of(from) + 1;
	if (!room) return size;
	if (room < size) return failed(NO_ROOM), 0;
	for (int i = 0; i < size; i++) to[i] = how == LOWER ? towlower(from[i]) : towupper(from[i]);
	return size;
}
FUNCTION(int, LCMapStringEx)(const wide *language, uint32_t flags, const wide *from, int size, wide *to, int room, void *version, void *more, size_t handle) {
	return windows_LCMapStringW(0, flags, from, size, to, room);
}
