/*
 * `_open` and the other functions with a number for each file, on top of the handles of the system. A file is a text if the program does not say that it is not:
 * then the program sees CR LF as LF, and a Ctrl-Z ends it. They are made from what the manuals of Microsoft say.
 */
#include "windows_descriptors.h"

enum { MOST = 1024, CTRL_Z = 26 };
static struct descriptor descriptors[MOST] = {{HANDLE(0), 1}, {HANDLE(1), 1}, {HANDLE(2), 1}};
static int default_mode = TEXT;

int gander_error(void) {
	static const struct { uint8_t windows, number; } errors[] = {
		{NO_FILE, ENOENT}, {DENIED, EACCES}, {IN_USE, EACCES}, {BAD_HANDLE, EBADF}, {NO_PLACE, ENOMEM}, {IS_THERE, EEXIST}, {WAS_THERE, EEXIST}, {BAD_PARAMETER, EINVAL}, {BEFORE_START, EINVAL},
	};
	for (int i = 0; i < sizeof errors / sizeof *errors; i++) if (errors[i].windows == LAST_ERROR) return errno = errors[i].number, -1;
	return gander_unknown(), -1;
}
struct descriptor *gander_descriptor(int number) {
	return number >= 0 && number < MOST && descriptors[number].handle ? &descriptors[number] : (errno = EBADF, (struct descriptor *)0);
}
/* The first number that is free, as Windows gives it. */
static int add(struct descriptor made) {
	for (int i = 0; i < MOST; i++) if (!descriptors[i].handle) return descriptors[i] = made, i;
	return gander_unknown(), -1;
}
static int is_terminal(const struct descriptor *file) {
	struct handle *handle = gander_handle(file->handle, TERMINAL | ON_DISK);
	return handle && handle->kind == TERMINAL;
}
static int refused(int error) { return errno = error, -1; }

int gander_open_descriptor(const char *path, int flags, int sharing, int permissions) {
	// NOINHERIT, SHORT_LIVED, SEQUENTIAL and RANDOM change nothing here.
	enum { ACCESS = 3, KNOWN = ACCESS | APPENDING | CREATING | EMPTYING | ONLY_NEW | TEXT | BINARY | 0x80 | 0x1000 | 0x20 | 0x10, CAN_WRITE = 0x80 };
	int how = !(flags & CREATING) ? flags & EMPTYING ? OLD_EMPTIED : OLD_ONLY : flags & ONLY_NEW ? NEW_ONLY : flags & EMPTYING ? NEW_ALWAYS : OLD_OR_NEW;
	int asks = flags & ACCESS, writes = WRITES | APPENDS, access = asks == ONLY_READS ? READS : asks == ONLY_WRITES ? writes : READS | writes;
	if (flags & ~KNOWN || flags & CREATING && !(permissions & CAN_WRITE) || flags & EMPTYING && asks == ONLY_READS) gander_unknown();
	int share = sharing == SHARED ? SHARES_READING | SHARES_WRITING : sharing == NO_WRITING ? SHARES_READING : sharing == NO_READING ? SHARES_WRITING : sharing == SAFE && asks == ONLY_READS ? SHARES_READING : 0;
	if (asks == ACCESS || !share && sharing != ALONE && sharing != SAFE) return refused(EINVAL);
	void *handle = gander_open(path, access, share, how);
	if (handle == NO_HANDLE) return gander_error();
	int number = add((struct descriptor){handle, !(flags & BINARY) && (flags & TEXT || default_mode == TEXT), flags & APPENDING});
	// A Ctrl-Z at the end would hide what the program adds after it.
	char last;
	int64_t size;
	uint32_t got;
	if (!descriptors[number].is_text || asks != BOTH || (size = windows__lseeki64(number, 0, SEEK_END)) <= 0) return number;
	windows__lseeki64(number, -1, SEEK_END);
	if (windows_ReadFile(handle, &last, 1, &got, 0) && last == CTRL_Z) windows__lseeki64(number, -1, SEEK_END), windows_SetEndOfFile(handle);
	windows__lseeki64(number, 0, SEEK_SET);
	return number;
}

/* CR LF as LF, in the memory of the program, until a Ctrl-Z. */
static int translate(struct descriptor *file, char *start, uint32_t size) {
	char *to = start;
	for (char *from = start, *end = start + size; from < end; *to++ = *from++) {
		if (*from == CTRL_Z) return file->is_ended = 1, to - start;
		if (*from != '\r') continue;
		if (from + 1 < end) {
			if (from[1] == '\n') from++;
			continue;
		}
		char next;
		uint32_t got;
		if (!windows_ReadFile(file->handle, &next, 1, &got, 0) || !got) continue;
		if (next == '\n') *from = '\n';
		else if (is_terminal(file)) gander_unknown(); // nobody can give the letter back
		else windows_SetFilePointerEx(file->handle, -1, 0, SEEK_CUR);
	}
	return to - start;
}
FUNCTION(int, _read)(int number, void *to, uint32_t size) {
	struct descriptor *file = gander_descriptor(number);
	uint32_t got;
	if (!file) return -1;
	if (!to || size > INT_MAX) return refused(EINVAL);
	if (file->is_text && file->is_ended) return 0;
	if (!windows_ReadFile(file->handle, to, size, &got, 0)) return LAST_ERROR == DENIED ? refused(EBADF) : gander_error();
	return file->is_text ? translate(file, to, got) : got;
}
FUNCTION(int, _write)(int number, const void *from, uint32_t size) {
	struct descriptor *file = gander_descriptor(number);
	uint32_t put;
	if (!file) return -1;
	if (!size) return 0;
	if (!from || size > INT_MAX) return refused(EINVAL);
	if (file->appends) windows_SetFilePointerEx(file->handle, 0, 0, SEEK_END);
	if (!file->is_text || is_terminal(file)) return windows_WriteFile(file->handle, from, size, &put, 0) ? put : LAST_ERROR == DENIED ? refused(EBADF) : gander_error();
	for (uint32_t done = 0; done < size;) {
		char part[1024], made[2 * sizeof part];
		uint32_t count = size - done < sizeof part ? size - done : sizeof part, used = 0;
		simulated_memcpy(part, (const char *)from + done, count);
		for (uint32_t i = 0; i < count; made[used++] = part[i++]) if (part[i] == '\n') made[used++] = '\r';
		if (!windows_WriteFile(file->handle, made, used, &put, 0)) return LAST_ERROR == DENIED ? refused(EBADF) : gander_error();
		done += count;
	}
	return size;
}
FUNCTION(int64_t, _lseeki64)(int number, int64_t distance, int from) {
	struct descriptor *file = gander_descriptor(number);
	if (!file) return -1;
	if (from < SEEK_SET || from > SEEK_END) return refused(EINVAL);
	if (file->is_ended && from == SEEK_CUR) return gander_unknown(), -1; // it read more than what the program saw
	if (!windows_SetFilePointerEx(file->handle, distance, &distance, from)) return gander_error();
	return file->is_ended = 0, distance;
}
FUNCTION(int64_t, _telli64)(int number) { return windows__lseeki64(number, 0, SEEK_CUR); }
/* A place that a `long` cannot say. */
static small as_small(int64_t value) { return value > INT_MAX ? (intptr_t)gander_unknown() : value; }
FUNCTION(small, _lseek)(int number, small distance, int from) { return as_small(windows__lseeki64(number, distance, from)); }
FUNCTION(small, _tell)(int number) { return as_small(windows__telli64(number)); }
FUNCTION(int64_t, _filelengthi64)(int number) {
	struct descriptor *file = gander_descriptor(number);
	int64_t size;
	return !file ? -1 : windows_GetFileSizeEx(file->handle, &size) ? size : gander_error();
}
FUNCTION(small, _filelength)(int number) { return as_small(windows__filelengthi64(number)); }
FUNCTION(int, _eof)(int number) {
	struct descriptor *file = gander_descriptor(number);
	return !file ? -1 : file->is_ended || windows__telli64(number) >= windows__filelengthi64(number);
}
FUNCTION(int, _chsize_s)(int number, int64_t size) {
	struct descriptor *file = gander_descriptor(number);
	int64_t before;
	if (!file) return EBADF;
	if (size < 0) return errno = EINVAL;
	if (!windows_SetFilePointerEx(file->handle, 0, &before, SEEK_CUR)) return gander_error(), errno;
	windows_SetFilePointerEx(file->handle, size, 0, SEEK_SET);
	int is_done = windows_SetEndOfFile(file->handle);
	if (!is_done) errno = EBADF; // the only error: it is not open for writing
	return windows_SetFilePointerEx(file->handle, before, 0, SEEK_SET), is_done ? 0 : errno;
}
FUNCTION(int, _chsize)(int number, small size) { return windows__chsize_s(number, size) ? -1 : 0; }
FUNCTION(int, _commit)(int number) {
	struct descriptor *file = gander_descriptor(number);
	return !file ? -1 : windows_FlushFileBuffers(file->handle) ? 0 : refused(EBADF);
}
FUNCTION(int, _isatty)(int number) {
	struct descriptor *file = gander_descriptor(number);
	return file && is_terminal(file);
}

FUNCTION(int, _close)(int number) {
	struct descriptor *file = gander_descriptor(number);
	if (!file) return -1;
	void *handle = file->handle;
	file->handle = 0;
	return windows_CloseHandle(handle) ? 0 : gander_error();
}
FUNCTION(int, _dup2)(int number, int to) {
	struct descriptor *file = gander_descriptor(number);
	if (!file) return -1;
	if (to < 0 || to >= MOST) return refused(EBADF);
	if (to == number) return 0;
	if (descriptors[to].handle) windows__close(to);
	descriptors[to] = *file;
	return windows_DuplicateHandle(THIS_PROCESS, file->handle, THIS_PROCESS, &descriptors[to].handle, 0, 1, 2) ? 0 : gander_error();
}
FUNCTION(int, _dup)(int number) {
	int to = 0;
	while (to < MOST - 1 && descriptors[to].handle) to++;
	return windows__dup2(number, to) ? -1 : to;
}
/* The handle is of the descriptor from now on. */
FUNCTION(void *, _get_osfhandle)(int number) {
	struct descriptor *file = gander_descriptor(number);
	return file ? file->handle : NO_HANDLE;
}
FUNCTION(int, _open_osfhandle)(void *handle, int flags) {
	enum { KNOWN = APPENDING | TEXT | BINARY | BOTH | ONLY_WRITES | 0x80 };
	if (flags & ~KNOWN) return gander_unknown(), -1;
	return gander_handle(handle, TERMINAL | ON_DISK) ? add((struct descriptor){handle, !!(flags & TEXT), flags & APPENDING}) : gander_error();
}

static int is_mode(int mode) { return mode == TEXT || mode == BINARY; }
FUNCTION(int, _setmode)(int number, int mode) {
	struct descriptor *file = gander_descriptor(number);
	if (!file) return -1;
	if (!is_mode(mode)) return gander_unknown(), -1; // the ones of Unicode
	int before = file->is_text ? TEXT : BINARY;
	return file->is_text = mode == TEXT, before;
}
FUNCTION(int, _set_fmode)(int mode) { return is_mode(mode) ? default_mode = mode, 0 : (errno = EINVAL); }
FUNCTION(int, _get_fmode)(int *to) { return to ? *to = default_mode, 0 : (errno = EINVAL); }
FUNCTION(int *, __p__fmode)(void) { return &default_mode; }

#define TAKES_PATH(path) char bytes[LONGEST_PATH]; if (!path) return refused(EINVAL); gander_as_bytes(bytes, path);
FUNCTION(int, _sopen)(const char *path, int flags, int sharing, int permissions) { return path ? gander_open_descriptor(gander_checked(path), flags, sharing, permissions) : refused(EINVAL); }
FUNCTION(int, _wsopen)(const wide *path, int flags, int sharing, int permissions) { TAKES_PATH(path) return gander_open_descriptor(bytes, flags, sharing, permissions); }
FUNCTION(int, _open)(const char *path, int flags, int permissions) { return windows__sopen(path, flags, SHARED, permissions); }
FUNCTION(int, _wopen)(const wide *path, int flags, int permissions) { return windows__wsopen(path, flags, SHARED, permissions); }
FUNCTION(int, _sopen_s)(int *to, const char *path, int flags, int sharing, int permissions) { return !to ? errno = EINVAL : (*to = windows__sopen(path, flags, sharing, permissions)) < 0 ? errno : 0; }
FUNCTION(int, _wsopen_s)(int *to, const wide *path, int flags, int sharing, int permissions) { return !to ? errno = EINVAL : (*to = windows__wsopen(path, flags, sharing, permissions)) < 0 ? errno : 0; }

static int access(const char *path) {
	int64_t result = gander_told(__syscall(SYS_access, path, F_OK)); // the program can read and write all the files
	return result < 0 ? gander_error() : 0;
}
FUNCTION(int, _access)(const char *path, int mode) { return path && !(mode & ~6) ? access(gander_checked(path)) : refused(EINVAL); }
FUNCTION(int, _waccess)(const wide *path, int mode) { if (mode & ~6) return refused(EINVAL); TAKES_PATH(path) return access(bytes); }
FUNCTION(int, _access_s)(const char *path, int mode) { return windows__access(path, mode) ? errno : 0; }
FUNCTION(int, _waccess_s)(const wide *path, int mode) { return windows__waccess(path, mode) ? errno : 0; }

FUNCTION(int, remove)(const char *path) { return windows_DeleteFileA(path) ? 0 : gander_error(); }
FUNCTION(int, _wremove)(const wide *path) { return windows_DeleteFileW(path) ? 0 : gander_error(); }
ALSO(_unlink, remove) ALSO(_wunlink, _wremove)
/* The manual says that a file with the new name is this error, and not `EEXIST`. */
static int renamed(int is_done) { return is_done ? 0 : LAST_ERROR == WAS_THERE ? refused(EACCES) : gander_error(); }
FUNCTION(int, rename)(const char *from, const char *to) { return renamed(windows_MoveFileA(from, to)); }
FUNCTION(int, _wrename)(const wide *from, const wide *to) { return renamed(windows_MoveFileW(from, to)); }
