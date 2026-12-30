/*
 * What a program can ask about a file: its size, its times and which file it is, in the shapes of the system and of the C library. They are made from what the
 * manuals of Microsoft say.
 */
#include "windows_descriptors.h"
#include <strings.h>

enum { IS_FILE = 0x20, UNIT = 0x1000 };
/* The number of the disk C: of this Windows. */
enum { DISK = 0x6a2d10f3 };
static uint64_t time_of(const struct stat *about) { return (about->st_mtim.tv_sec + FROM_1601) * TICKS; }
static int describe(const void *handle, struct stat *to) {
	struct handle *file = gander_handle(handle, TERMINAL | ON_DISK);
	if (!file) return 0;
	return file->kind == TERMINAL ? gander_unknown(), 0 : (__syscall(SYS_fstat, file->number, to), 1);
}

FUNCTION(int, GetFileTime)(void *handle, uint64_t *made, uint64_t *used, uint64_t *changed) {
	struct stat about;
	if (!describe(handle, &about)) return 0;
	uint64_t *const all[] = {made, used, changed};
	for (int i = 0; i < 3; i++) if (all[i]) *all[i] = time_of(&about);
	return 1;
}
struct by_handle { uint32_t attributes, times[6], disk, high, low, names, index_high, index_low; };
FUNCTION(int, GetFileInformationByHandle)(void *handle, struct by_handle *to) {
	struct stat about;
	if (!describe(handle, &about)) return 0;
	uint64_t time = time_of(&about);
	*to = (struct by_handle){IS_FILE, .disk = DISK, .high = about.st_size >> 32, .low = about.st_size, .names = about.st_nlink, .index_low = about.st_ino};
	for (int i = 0; i < 3; i++) memcpy(to->times + i * 2, &time, 8);
	return 1;
}
FUNCTION(int, GetFileInformationByHandleEx)(void *handle, int what, void *to, uint32_t room) {
	struct stat about;
	if (!describe(handle, &about)) return 0;
	uint64_t time = time_of(&about);
	struct { uint64_t times[4]; uint32_t attributes; } basic = {{time, time, time, time}, IS_FILE};
	struct { uint64_t taken, size; uint32_t names; uint8_t is_going, is_folder; } standard = {(about.st_size + UNIT - 1) & -UNIT, about.st_size, about.st_nlink};
	struct { uint32_t attributes, tag; } attributes = {IS_FILE};
	struct { uint64_t disk, file[2]; } which = {DISK, {about.st_ino}};
	const struct { int what; const void *at; size_t size; } all[] = {{0, &basic, sizeof basic}, {1, &standard, sizeof standard}, {9, &attributes, sizeof attributes}, {18, &which, sizeof which}};
	for (int i = 0; i < sizeof all / sizeof *all; i++) {
		if (all[i].what != what) continue;
		return room < all[i].size ? failed(BAD_LENGTH), 0 : (memcpy(to, all[i].at, all[i].size), 1);
	}
	return gander_unknown(), 0;
}

/*
 * The four shapes of `_stat`. The numbers in their names are the bits of a time and of the size.
 */
struct common { uint32_t disk; uint16_t number, mode, names, user, group; uint32_t same_disk; };
struct stat64i32 { struct common common; int32_t size; int64_t used, changed, made; };
struct stat64 { struct common common; int64_t size, used, changed, made; };
struct stat32 { struct common common; int32_t size, used, changed, made; };
struct stat32i64 { struct common common; int64_t size; int32_t used, changed, made; };

enum { TOO_LARGE = 132 }; // the `EOVERFLOW` of Windows
enum { OF_FILE = 0x8000, OF_SCREEN = 0x2000, CAN_READ_AND_WRITE = 0x1b6, CAN_RUN = 0x49, DRIVE_C = 2 };
static int by_path(const char *path, struct stat *about, struct common *to) {
	static const char *const programs[] = {".exe", ".cmd", ".bat", ".com"};
	if (!gander_describe(path, about)) return gander_error();
	const char *end = strrchr(path, '.');
	*to = (struct common){DRIVE_C, .mode = OF_FILE | CAN_READ_AND_WRITE, .names = 1, .same_disk = DRIVE_C};
	for (int i = 0; end && i < 4; i++) if (!strcasecmp(end, programs[i])) to->mode |= CAN_RUN;
	return 0;
}
static int by_wide_path(const wide *path, struct stat *about, struct common *to) {
	char bytes[LONGEST_PATH];
	return gander_as_bytes(bytes, path), by_path(bytes, about, to);
}
static int by_descriptor(int number, struct stat *about, struct common *to) {
	struct descriptor *file = gander_descriptor(number);
	if (!file) return -1;
	struct handle *handle = gander_handle(file->handle, TERMINAL | ON_DISK);
	if (!handle) return gander_error();
	if (handle->kind == TERMINAL) {
		*about = (struct stat){};
		*to = (struct common){number, .mode = OF_SCREEN | CAN_READ_AND_WRITE, .names = 1, .same_disk = number};
		return 0;
	}
	__syscall(SYS_fstat, handle->number, about);
	*to = (struct common){.mode = OF_FILE | CAN_READ_AND_WRITE, .names = 1};
	return 0;
}
#define FILL(how) \
	struct stat about; struct common common; \
	if (how) return -1; \
	if (sizeof to->size == 4 && about.st_size > INT32_MAX) return errno = TOO_LARGE, -1; \
	return *to = (__typeof(*to)){common, about.st_size, about.st_atim.tv_sec, about.st_mtim.tv_sec, about.st_ctim.tv_sec}, 0;
#define STAT(shape, number, by_name, by_letters) \
	FUNCTION(int, number)(int file, struct shape *to) { FILL(by_descriptor(file, &about, &common)) } \
	FUNCTION(int, by_name)(const char *path, struct shape *to) { FILL(by_path(gander_checked(path), &about, &common)) } \
	FUNCTION(int, by_letters)(const wide *path, struct shape *to) { FILL(by_wide_path(path, &about, &common)) }
STAT(stat64i32, _fstat64i32, _stat64i32, _wstat64i32) STAT(stat64, _fstat64, _stat64, _wstat64)
STAT(stat32, _fstat32, _stat32, _wstat32) STAT(stat32i64, _fstat32i64, _stat32i64, _wstat32i64)
/* What the headers of Microsoft say that these names are. */
ALSO(_fstat, _fstat64i32) ALSO(_stat, _stat64i32) ALSO(_wstat, _wstat64i32) ALSO(_fstati64, _fstat64) ALSO(_stati64, _stat64) ALSO(_wstati64, _wstat64)
