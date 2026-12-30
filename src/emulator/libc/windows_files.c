/*
 * The files of the system, on top of the ones of the emulator: how a program opens, reads, writes and measures one. They are made from what the manuals of
 * Microsoft say. `fopen` and `_open` use these too.
 */
#include "windows_files.h"

/* Whether a handle that shares a file so does not let another one have this access. One that only asks for the size and the like forbids nothing. */
static int forbids(uint32_t own_access, uint32_t share, uint32_t access) {
	return own_access && (access & READS && !(share & SHARES_READING) || access & (WRITES | APPENDS) && !(share & SHARES_WRITING) || access & DELETES && !(share & SHARES_DELETING));
}
void *gander_open(const char *path, uint32_t access, uint32_t share, uint32_t how) {
	static uint32_t openings;
	int writes = access & (WRITES | APPENDS), flags = !writes ? O_RDONLY : access & READS ? O_RDWR : O_WRONLY, was_there = 0;
	if (writes == APPENDS) flags |= O_APPEND;
	if (how == NEW_ONLY) flags |= O_CREAT | O_EXCL;
	if (how == NEW_ALWAYS) flags |= O_CREAT | O_TRUNC;
	if (how == OLD_EMPTIED) flags |= O_TRUNC;
	int64_t number = __syscall(SYS_open, path, flags, 0666);
	if (how == OLD_OR_NEW && !(was_there = number != -ENOENT)) number = __syscall(SYS_open, path, flags | O_CREAT, 0666);
	if (number == -EMFILE) gander_unknown(); // Windows has room for more
	if (gander_told(number) < 0) return NO_HANDLE;
	struct stat about;
	__syscall(SYS_fstat, number, &about);
	if (flags & O_TRUNC) gander_will_change(about.st_ino);
	EACH_OPEN(other) if (other->file == about.st_ino && (forbids(other->access, other->share, access) || forbids(access, share, other->access))) {
		if (flags & O_TRUNC) gander_unknown(); // the file is already empty here
		__syscall(SYS_close, number);
		return failed(IN_USE), NO_HANDLE;
	}
	if (how == NEW_ALWAYS || how == OLD_OR_NEW) LAST_ERROR = was_there ? WAS_THERE : 0;
	return gander_add_handle((struct handle){ON_DISK, share, .access = access, .number = number, .file = about.st_ino, .opening = ++openings});
}

/* What a program asks for, with the numbers of Windows for many things at once. */
static uint32_t access_of(uint32_t asked) {
	static const struct { uint32_t asked, access; } all[] = {
		{0x80000000, READS}, {0x40000000, WRITES | APPENDS}, {0x10000000, READS | WRITES | APPENDS | DELETES}, {READS, READS}, {WRITES, WRITES}, {APPENDS, APPENDS}, {DELETES, DELETES},
	};
	uint32_t access = 0;
	if (asked & 0x2000000) gander_unknown(); // all that the user can do
	for (int i = 0; i < sizeof all / sizeof *all; i++) if (asked & all[i].asked) access |= all[i].access;
	return access;
}
static void *create(const char *path, uint32_t asked, uint32_t share, uint32_t how, uint32_t flags, void *like) {
	// To delete it at the end, to read whole sectors, and letters that have a case.
	enum { LATER = 0x40000000, OTHER_WAYS = 0x04000000 | 0x20000000 | 0x01000000, KNOWN_ATTRIBUTES = 0x80 | 0x20, ATTRIBUTES = 0xffff };
	int is_new = how != OLD_ONLY && how != OLD_EMPTIED;
	if (flags & OTHER_WAYS || is_new && (like || flags & ATTRIBUTES & ~KNOWN_ATTRIBUTES)) return gander_unknown();
	if (how < NEW_ONLY || how > OLD_EMPTIED || share & ~7 || how == OLD_EMPTIED && !(access_of(asked) & WRITES)) return failed(BAD_PARAMETER), NO_HANDLE;
	void *made = gander_open(path, access_of(asked), share, how);
	if (made != NO_HANDLE) gander_handle(made, ON_DISK)->is_later = !!(flags & LATER);
	return made;
}
FUNCTION(void *, CreateFileA)(const char *path, uint32_t access, uint32_t share, void *security, uint32_t how, uint32_t flags, void *like) {
	return create(gander_checked(path), access, share, how, flags, like);
}
FUNCTION(void *, CreateFileW)(const wide *path, uint32_t access, uint32_t share, void *security, uint32_t how, uint32_t flags, void *like) {
	char bytes[LONGEST_PATH];
	return gander_as_bytes(bytes, path), create(bytes, access, share, how, flags, like);
}

/* OVERLAPPED. Here it only says the place in the file, and gets how many bytes there were. */
struct place { uint64_t error, done, offset; void *event; };
enum { TO_THE_END = -1 };
static struct handle *usable(const void *handle, uint32_t access, const struct place *place) {
	struct handle *file = gander_handle(handle, TERMINAL | ON_DISK);
	if (!file) return 0;
	if (!(file->access & access)) return failed(DENIED);
	if (place && (place->event || file->kind == TERMINAL) || file->is_later) return gander_unknown();
	gander_will_use(file, access != READS);
	return file;
}
static void finish(const struct handle *file, struct place *place, uint64_t offset, uint64_t done) {
	if (!place) return;
	place->error = 0, place->done = done;
	__syscall(SYS_lseek, file->number, offset + done, SEEK_SET);
}
FUNCTION(int, ReadFile)(void *handle, void *to, uint32_t size, uint32_t *done, struct place *place) {
	if (done || !place) *done = 0; // without both, a real Windows ends the program here too
	struct handle *file = usable(handle, READS, place);
	if (!file) return 0;
	uint64_t offset = place ? place->offset : 0;
	int64_t got = gander_told(place ? __syscall(SYS_pread64, file->number, to, size, offset) : __syscall(SYS_read, file->number, to, size));
	if (got < 0) return 0;
	if (done) *done = got;
	finish(file, place, offset, got);
	return place && size && !got ? failed(AT_END), 0 : 1;
}
FUNCTION(int, WriteFile)(void *handle, const void *from, uint32_t size, uint32_t *done, struct place *place) {
	if (done || !place) *done = 0;
	struct handle *file = usable(handle, WRITES | APPENDS, place);
	if (!file) return 0;
	uint64_t offset = place ? place->offset : 0;
	if (place && offset == TO_THE_END) offset = __syscall(SYS_lseek, file->number, 0, SEEK_END);
	int64_t put = gander_told(place ? __syscall(SYS_pwrite64, file->number, from, size, offset) : __syscall(SYS_write, file->number, from, size));
	if (put < 0) return 0;
	if (done) *done = put;
	return finish(file, place, offset, put), 1;
}
/* What the program wrote is already in the file. */
FUNCTION(int, FlushFileBuffers)(void *handle) {
	struct handle *file = gander_handle(handle, ON_DISK);
	return file && (file->access & (WRITES | APPENDS) || failed(DENIED));
}

/* A new position. -1: the program has the error. */
static int64_t move(const void *handle, int64_t distance, uint32_t from) {
	struct handle *file = gander_handle(handle, TERMINAL | ON_DISK);
	if (!file) return -1;
	if (file->kind == TERMINAL || file->is_later || from > SEEK_END) return gander_unknown(), -1;
	int64_t at = __syscall(SYS_lseek, file->number, distance, from);
	return at < 0 ? failed(BEFORE_START), -1 : at;
}
FUNCTION(int, SetFilePointerEx)(void *handle, int64_t distance, int64_t *to, uint32_t from) {
	int64_t at = move(handle, distance, from);
	if (at >= 0 && to) *to = at;
	return at >= 0;
}
/* Without an error, the lower half can also be -1. */
static uint32_t lower(int64_t value, uint32_t *higher) {
	if (value < 0) return -1;
	if (higher) *higher = value >> 32;
	if ((uint32_t)value == (uint32_t)-1) LAST_ERROR = 0;
	return value;
}
FUNCTION(uint32_t, SetFilePointer)(void *handle, small distance, uint32_t *higher, uint32_t from) {
	int64_t at = move(handle, higher ? (int64_t)((uint64_t)*higher << 32 | (uint32_t)distance) : distance, from);
	return at > UINT32_MAX && !higher ? (uintptr_t)gander_unknown() : lower(at, higher);
}
static int64_t size_of(const void *handle) {
	struct handle *file = gander_handle(handle, TERMINAL | ON_DISK);
	if (!file) return -1;
	struct stat about;
	if (file->kind == TERMINAL) return gander_unknown(), -1;
	return __syscall(SYS_fstat, file->number, &about), about.st_size;
}
FUNCTION(int, GetFileSizeEx)(void *handle, int64_t *to) {
	int64_t size = size_of(handle);
	return size >= 0 ? *to = size, 1 : 0;
}
FUNCTION(uint32_t, GetFileSize)(void *handle, uint32_t *higher) { return lower(size_of(handle), higher); }
FUNCTION(int, SetEndOfFile)(void *handle) {
	struct handle *file = gander_handle(handle, ON_DISK);
	if (!file) return 0;
	if (!(file->access & WRITES)) return failed(DENIED), 0;
	gander_will_use(file, 1);
	return gander_told(__syscall(SYS_ftruncate, file->number, __syscall(SYS_lseek, file->number, 0, SEEK_CUR))) >= 0;
}

/*
 * Locks of a part of a file. There is one process, so a lock only matters for the other handles of the same file. It stops where one would.
 */
static struct lock { uint32_t opening; uint64_t file, from, size; int is_shared; } locks[64];
#define EACH_LOCK(each) for (struct lock *each = locks; each < locks + 64; each++)
void gander_will_change(uint64_t file) {
	if (gander_is_mapped(file)) gander_unknown(); // the memory would change too
}
void gander_will_use(const struct handle *file, int is_writing) {
	if (file->kind != ON_DISK) return;
	if (is_writing) gander_will_change(file->file);
	EACH_LOCK(lock) if (lock->opening && lock->file == file->file && (is_writing ? lock->is_shared || lock->opening != file->opening : !lock->is_shared && lock->opening != file->opening)) gander_unknown();
}
void gander_forget_locks(const struct handle *file) {
	EACH_OPEN(other) if (other != file && other->opening == file->opening) return;
	EACH_LOCK(lock) if (lock->opening == file->opening) lock->opening = 0;
}
FUNCTION(int, LockFileEx)(void *handle, uint32_t how, uint32_t reserved, uint32_t low, uint32_t high, struct place *place) {
	enum { ALONE = 2 };
	struct handle *file = gander_handle(handle, ON_DISK);
	if (!file) return 0;
	struct lock made = {file->opening, file->file, place->offset, (uint64_t)high << 32 | low, !(how & ALONE)}, *empty = 0;
	if (place->event || !(file->access & (READS | WRITES))) return gander_unknown(), 0;
	EACH_LOCK(lock) {
		if (!lock->opening) empty = lock;
		else if (lock->file == file->file && lock->from < made.from + made.size && made.from < lock->from + lock->size && !(lock->is_shared && made.is_shared)) gander_unknown();
	}
	return empty ? *empty = made, 1 : (gander_unknown(), 0);
}
FUNCTION(int, UnlockFileEx)(void *handle, uint32_t reserved, uint32_t low, uint32_t high, struct place *place) {
	struct handle *file = gander_handle(handle, ON_DISK);
	if (!file) return 0;
	EACH_LOCK(lock) if (lock->opening == file->opening && lock->from == place->offset && lock->size == ((uint64_t)high << 32 | low)) return lock->opening = 0, 1;
	return failed(NOT_LOCKED), 0;
}
FUNCTION(int, LockFile)(void *handle, uint32_t low, uint32_t high, uint32_t size, uint32_t more) {
	enum { AT_ONCE = 1, ALONE = 2 };
	return windows_LockFileEx(handle, AT_ONCE | ALONE, 0, size, more, &(struct place){.offset = (uint64_t)high << 32 | low});
}
FUNCTION(int, UnlockFile)(void *handle, uint32_t low, uint32_t high, uint32_t size, uint32_t more) {
	return windows_UnlockFileEx(handle, 0, size, more, &(struct place){.offset = (uint64_t)high << 32 | low});
}
