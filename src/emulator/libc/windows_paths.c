/*
 * The names of files, and what a program can ask or do with only a name. The emulator says which names are of the same file, so here a path stays as the program
 * wrote it. The program runs in `C:\`. They are made from what the manuals of Microsoft say.
 */
#include "windows_files.h"
#include <stdio.h>
#include <strings.h>

#define FOLDER "C:\\"
static int is_slash(char letter) { return letter == '\\' || letter == '/'; }

/* `CON`, `nul.txt` and `COM1` are devices in every folder. */
static int is_device(const char *name, size_t size) {
	static const char *const names[] = {"CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"};
	size_t until = strcspn(name, ". :");
	if (until < size) size = until;
	if (size == 4 && (!strncasecmp(name, "COM", 3) || !strncasecmp(name, "LPT", 3)) && name[3] >= '0' && name[3] <= '9') return 1;
	for (int i = 0; i < sizeof names / sizeof *names; i++) if (strlen(names[i]) == size && !strncasecmp(name, names[i], size)) return 1;
	return 0;
}
const char *gander_checked(const char *path) {
	int is_whole = path && !strncmp(path, "\\\\?\\", 4); // Windows takes it as it is, so `..` is a name there
	const char *part = is_whole ? path + 4 : path;
	if (!path || !*part || !is_whole && strlen(path) >= LONGEST_NAME || !strncmp(path, "\\\\.\\", 4)) gander_unknown();
	if (part[0] && part[1] == ':') part += 2;
	for (const char *at = part; *at; at++) if ((unsigned char)*at < 32 || strchr("<>:\"|?*", *at)) gander_unknown();
	while (*part) {
		size_t size = strcspn(part, "\\/"), dots = strspn(part, ".");
		int goes = size && size == dots && size < 3; // `.` and `..`
		if (is_device(part, size) || size && !goes && strchr(". ", part[size - 1]) || is_whole && goes) gander_unknown();
		part += size;
		if (*part && !*++part) gander_unknown(); // a folder
	}
	return path;
}
void gander_as_bytes(char to[LONGEST_PATH], const wide *path) {
	enum { STRICT = 0x80 };
	if (!path || !windows_WideCharToMultiByte(UTF8, STRICT, path, -1, to, LONGEST_PATH, 0, 0)) gander_unknown();
	gander_checked(to);
}
/* A function that takes a path, for both kinds of letters. */
#define WITH_PATH(type, name, other, result) \
	static type other(const char *path) { result } \
	FUNCTION(type, name##A)(const char *path) { return other(gander_checked(path)); } \
	FUNCTION(type, name##W)(const wide *path) { char bytes[LONGEST_PATH]; return gander_as_bytes(bytes, path), other(bytes); }

int gander_describe(const char *path, struct stat *to) { return gander_told(__syscall(SYS_stat, path, to)) >= 0; }

enum { IS_FILE = 0x20, NO_ATTRIBUTES = -1 };
struct about { uint32_t attributes, made[2], used[2], changed[2], high, low; };
WITH_PATH(uint32_t, GetFileAttributes, attributes_of, struct stat about; return gander_describe(path, &about) ? IS_FILE : NO_ATTRIBUTES;)
static int tell_about(const char *path, int level, struct about *to) {
	struct stat about;
	if (level) return gander_unknown(), 0;
	if (!gander_describe(path, &about)) return 0;
	uint64_t time = (about.st_mtim.tv_sec + FROM_1601) * TICKS;
	*to = (struct about){IS_FILE, .high = about.st_size >> 32, .low = about.st_size};
	return memcpy(to->made, &time, 8), memcpy(to->used, &time, 8), memcpy(to->changed, &time, 8), 1;
}
FUNCTION(int, GetFileAttributesExA)(const char *path, int level, struct about *to) { return tell_about(gander_checked(path), level, to); }
FUNCTION(int, GetFileAttributesExW)(const wide *path, int level, struct about *to) { char bytes[LONGEST_PATH]; return gander_as_bytes(bytes, path), tell_about(bytes, level, to); }

/* An open file keeps its name, unless all that opened it let others delete it, or only ask about it. What happens then depends on the version of Windows. */
static int is_free(const char *path) {
	struct stat about;
	int has_open = gander_is_mapped(0);
	EACH_OPEN(file) has_open = 1;
	if (!has_open) return 1; // without this, one more call would need to know if the file is there
	if (__syscall(SYS_stat, path, &about)) return 1;
	if (gander_is_mapped(about.st_ino)) gander_unknown();
	has_open = 0;
	EACH_OPEN(file) if (file->file == about.st_ino) {
		if (file->access && !(file->share & SHARES_DELETING)) return failed(IN_USE), 0;
		has_open = 1;
	}
	return !has_open || (gander_unknown(), 0);
}
WITH_PATH(int, DeleteFile, delete, return is_free(path) && gander_told(__syscall(SYS_unlink, path)) >= 0;)

static int move(const char *from, const char *to, uint32_t flags) {
	enum { REPLACES = 1, COPIES = 2, WAITS = 8 };
	struct stat old, new;
	if (flags & ~(REPLACES | COPIES | WAITS)) return gander_unknown(), 0;
	if (!is_free(from)) return 0;
	if (flags & REPLACES && !is_free(to)) return gander_unknown(), 0; // the manual does not say the error
	// The same file can get its own name in other letters.
	if (!(flags & REPLACES)) {
		if (!gander_describe(from, &old)) return 0;
		if (!__syscall(SYS_stat, to, &new) && old.st_ino != new.st_ino) return failed(WAS_THERE), 0;
	}
	return gander_told(__syscall(SYS_rename, from, to)) >= 0;
}
FUNCTION(int, MoveFileExA)(const char *from, const char *to, uint32_t flags) { return move(gander_checked(from), gander_checked(to), flags); }
FUNCTION(int, MoveFileExW)(const wide *from, const wide *to, uint32_t flags) {
	char old[LONGEST_PATH], new[LONGEST_PATH];
	return gander_as_bytes(old, from), gander_as_bytes(new, to), move(old, new, flags);
}
FUNCTION(int, MoveFileA)(const char *from, const char *to) { return windows_MoveFileExA(from, to, 2); }
FUNCTION(int, MoveFileW)(const wide *from, const wide *to) { return windows_MoveFileExW(from, to, 2); }

/* The path from the drive. It only looks at the text. */
static void complete(char to[LONGEST_PATH], const char *path) {
	int has_drive = path && path[0] && path[1] == ':';
	const char *part = path;
	if (!path || !*path || is_slash(path[0]) && is_slash(path[1]) || has_drive && (path[0] | 0x20) != 'c' && !is_slash(path[2]) || strlen(path) > LONGEST_PATH - 4) gander_unknown();
	strcpy(to, FOLDER);
	if (has_drive) to[0] = path[0], part += 2;
	char *start = to + 3, *end = start;
	while (*part) {
		size_t size = strcspn(part, "\\/");
		int is_up = size == 2 && !strncmp(part, "..", 2), is_here = size == 1 && *part == '.';
		if (is_device(part, size)) gander_unknown();
		if (is_up) {
			if (end > start) end--;
			while (end > start && end[-1] != '\\') end--;
		} else if (size && !is_here) {
			if (strchr(". ", part[size - 1])) gander_unknown();
			memcpy(end, part, size), end += size;
			if (part[size]) *end++ = '\\';
		}
		if ((is_up || is_here) && !part[size] && end > start) end--; // no bar after the last folder
		part += size + !!part[size];
	}
	*end = 0;
}
/* Gives a text to the program as these functions do: how long it is, or how much room it needs. */
#define TELL(from) \
	size_t size = strlen(from) + 1; \
	if (size > room) return size; \
	return simulated_memcpy(to, from, size), size - 1;
#define TELL_WIDE(from) \
	int size = windows_MultiByteToWideChar(UTF8, 0, (const uint8_t *)from, -1, 0, 0); \
	if (size > room) return size; \
	return windows_MultiByteToWideChar(UTF8, 0, (const uint8_t *)from, -1, to, size) - 1;
static uint32_t tell(const char *from, uint32_t room, char *to) { TELL(from) }
static uint32_t tell_wide(const char *from, uint32_t room, wide *to) { TELL_WIDE(from) }
FUNCTION(uint32_t, GetFullPathNameA)(const char *path, uint32_t room, char *to, char **name) {
	char whole[LONGEST_PATH];
	complete(whole, path);
	uint32_t size = tell(whole, room, to);
	if (name && size < room) *name = to[size - 1] == '\\' ? 0 : strrchr(to, '\\') + 1;
	return size;
}
FUNCTION(uint32_t, GetFullPathNameW)(const wide *path, uint32_t room, wide *to, wide **name) {
	char bytes[LONGEST_PATH], whole[LONGEST_PATH];
	if (!path || !windows_WideCharToMultiByte(UTF8, 0, path, -1, bytes, sizeof bytes, 0, 0)) gander_unknown();
	complete(whole, bytes);
	uint32_t size = tell_wide(whole, room, to);
	if (name && size < room) for (*name = to + size; (*name)[-1] != '\\';) --*name;
	if (name && size < room && *name == to + size) *name = 0;
	return size;
}
FUNCTION(char *, _fullpath)(char *to, const char *path, size_t room) {
	char whole[LONGEST_PATH];
	complete(whole, path && *path ? path : ".");
	size_t size = strlen(whole) + 1;
	if (to && size > room) return errno = ERANGE, (char *)0;
	if (!to) to = malloc(room = size);
	return to ? simulated_memcpy(to, whole, size) : 0;
}
FUNCTION(wide *, _wfullpath)(wide *to, const wide *path, size_t room) {
	static const wide here[] = {'.', 0};
	uint32_t size = windows_GetFullPathNameW(path && *path ? path : here, 0, 0, 0);
	if (to && size > room) return errno = ERANGE, (wide *)0;
	if (!to) to = malloc(size * sizeof *to);
	return to ? windows_GetFullPathNameW(path && *path ? path : here, size, to, 0), to : 0;
}

/* These are always the same: the program cannot change its folder, and it has no environment that says where temporary files go. */
#define PLACE(name, text) \
	FUNCTION(uint32_t, name##A)(uint32_t room, char *to) { return tell(text, room, to); } \
	FUNCTION(uint32_t, name##W)(uint32_t room, wide *to) { return tell_wide(text, room, to); }
PLACE(GetCurrentDirectory, FOLDER) PLACE(GetTempPath, FOLDER "Windows\\")
FUNCTION(char *, _getcwd)(char *to, int room) {
	if (to && room < (int)sizeof FOLDER) return errno = ERANGE, (char *)0;
	if (!to) to = malloc(room > (int)sizeof FOLDER ? room : sizeof FOLDER);
	return to ? strcpy(to, FOLDER) : 0;
}
FUNCTION(wide *, _wgetcwd)(wide *to, int room) {
	if (to && room < (int)sizeof FOLDER) return errno = ERANGE, (wide *)0;
	if (!to) to = malloc((room > (int)sizeof FOLDER ? room : sizeof FOLDER) * sizeof *to);
	return to ? tell_wide(FOLDER, sizeof FOLDER, to), to : 0;
}
