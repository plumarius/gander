/*
 * What a HANDLE of the system is: the terminal, a file or a mapping. This is the only table of them. They are made from what the manuals of Microsoft say.
 */
#include "windows_files.h"

enum { MOST = 1280 };
struct handle gander_handles[MOST] = {
	{TERMINAL, .access = READS | WRITES, .number = 0}, {TERMINAL, .access = READS | WRITES, .number = 1}, {TERMINAL, .access = READS | WRITES, .number = 2},
};
int gander_handle_count = 3;

struct handle *gander_handle(const void *handle, unsigned kinds) {
	uintptr_t at = (uintptr_t)handle - (uintptr_t)HANDLE(0);
	if (!handle || handle == NO_HANDLE) return failed(BAD_HANDLE);
	if (at % 4 || at / 4 >= gander_handle_count) return gander_unknown(); // of another thing
	return gander_handles[at / 4].kind & kinds ? &gander_handles[at / 4] : failed(BAD_HANDLE);
}
/* A number that the program closed comes back as late as it can, so a program that still uses it gets an error. */
void *gander_add_handle(struct handle made) {
	static int last = 2;
	for (int i = 0; i < MOST; i++) {
		last = (last + 1) % MOST;
		if (gander_handles[last].kind & ~CLOSED) continue;
		gander_handles[last] = made;
		if (last >= gander_handle_count) gander_handle_count = last + 1;
		return HANDLE(last);
	}
	return gander_unknown();
}

int64_t gander_told(int64_t result) {
	static const struct { uint8_t linux; uint16_t windows; } errors[] = {{ENOENT, NO_FILE}, {EACCES, DENIED}, {EEXIST, IS_THERE}, {EFAULT, NO_POINTER}, {ENOMEM, NO_PLACE}};
	if (result >= 0) return result;
	for (int i = 0; i < sizeof errors / sizeof *errors; i++) if (errors[i].linux == -result) return failed(errors[i].windows), -1;
	return gander_unknown(), -1;
}

/* The one of the process is also what a function gives that could open nothing. */
#define THIS_THREAD ((void *)-2)
FUNCTION(int, CloseHandle)(void *handle) {
	if (handle == THIS_PROCESS || handle == THIS_THREAD) return 1;
	struct handle *closed = gander_handle(handle, TERMINAL | ON_DISK | MAPPING);
	if (!closed) return 0;
	if (closed->kind == MAPPING) gander_release(closed->mapping);
	else gander_forget_locks(closed), __syscall(SYS_close, closed->number);
	return closed->kind = CLOSED, 1;
}
FUNCTION(int, DuplicateHandle)(void *from, void *handle, void *into, void **to, uint32_t access, int is_inherited, uint32_t options) {
	enum { CLOSES = 1, SAME = 2 };
	if (from != THIS_PROCESS || into != THIS_PROCESS || !(options & SAME) || !to || handle == THIS_PROCESS || handle == THIS_THREAD) return gander_unknown(), 0;
	struct handle *found = gander_handle(handle, TERMINAL | ON_DISK | MAPPING);
	if (!found) return 0;
	struct handle made = *found;
	if (made.kind == MAPPING) gander_share(made.mapping);
	else if ((made.number = __syscall(SYS_dup, found->number)) < 0) return gander_unknown(), 0; // Windows has room for more
	*to = gander_add_handle(made);
	return options & CLOSES ? windows_CloseHandle(handle) : 1;
}
FUNCTION(uint32_t, GetFileType)(void *handle) {
	enum { DISK = 1, SCREEN = 2 };
	struct handle *file = gander_handle(handle, TERMINAL | ON_DISK);
	return file ? LAST_ERROR = 0, file->kind == TERMINAL ? SCREEN : DISK : 0;
}

static void *standard[] = {HANDLE(0), HANDLE(1), HANDLE(2)};
/* -10 is the input, and then the output and the errors. */
FUNCTION(void *, GetStdHandle)(uint32_t which) { return -10 - which < 3 ? standard[-10 - which] : (failed(BAD_HANDLE), NO_HANDLE); }
FUNCTION(int, SetStdHandle)(uint32_t which, void *handle) { return -10 - which < 3 ? standard[-10 - which] = handle, 1 : (failed(BAD_HANDLE), 0); }
/* It is not a console of Windows, so the program writes its texts with `WriteFile`. */
FUNCTION(int, GetConsoleMode)(void *handle, void *to) { return failed(BAD_HANDLE), 0; }
ALSO(GetConsoleScreenBufferInfo, GetConsoleMode)
