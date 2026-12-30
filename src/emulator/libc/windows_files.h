/*
 * What the files with the functions about files share: what a HANDLE is, and how to open, find and change a file.
 */
#include "windows.h"
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <sys/stat.h>
#include "syscall.h"

/* More errors of the system. */
enum {
	NO_FILE = 2, DENIED = 5, IN_USE = 32, AT_END = 38, IS_THERE = 80, BEFORE_START = 131, NOT_LOCKED = 158, WAS_THERE = 183, IS_EMPTY = 1006, NOT_ALIGNED = 1132,
};

/* What a program can do with a file that it opened. The first three are also what the others can do, with other numbers. */
enum { READS = 1, WRITES = 2, APPENDS = 4, DELETES = 0x10000 };
enum { SHARES_READING = 1, SHARES_WRITING = 2, SHARES_DELETING = 4 };
enum { NEW_ONLY = 1, NEW_ALWAYS, OLD_ONLY, OLD_OR_NEW, OLD_EMPTIED };
#define NO_HANDLE ((void *)-1)

enum { TERMINAL = 1, ON_DISK = 2, MAPPING = 4 };
struct handle {
	/* 0: closed. */
	uint8_t kind, share;
	/* It reads and writes while the program goes on. */
	uint8_t is_later;
	uint32_t access;
	/* What the emulator calls it. */
	int number;
	/* The same number for all the handles of a file. */
	uint64_t file;
	/* The same number for a handle and its copies. */
	uint32_t opening;
	struct mapping *mapping;
};
/* Numbers that no real address has. The first ones are the input, the output and the errors. */
#define HANDLE(number) ((void *)(uintptr_t)(0x50 + (number) * 4))
extern struct handle gander_handles[];
/* How many of them the program got at some time. */
extern int gander_handle_count;
#define EACH_OPEN(each) for (struct handle *each = gander_handles; each < gander_handles + gander_handle_count; each++) if (each->kind == ON_DISK)

/* `kinds`: the ones that the caller can use. 0: it is another thing, or closed, and the program has the error. */
struct handle *gander_handle(const void *handle, unsigned kinds);
void *gander_add_handle(struct handle made);
/* Gives the error of the emulator to the program, as Windows says it. */
int64_t gander_told(int64_t result);

/* `CreateFile`, with a path of UTF-8 and the access in the numbers of here. */
void *gander_open(const char *path, uint32_t access, uint32_t share, uint32_t how);
/* Before the file changes. It stops the program where another part of the program would see the change, or forbids it. */
void gander_will_change(uint64_t file);
void gander_will_use(const struct handle *file, int is_writing);
/* Before the handle is closed. The locks live as long as one of its copies. */
void gander_forget_locks(const struct handle *file);

/* A path of the program as UTF-8. It stops the program for the paths with a rule of their own, such as the ones of devices. */
enum { LONGEST_PATH = 4096 };
void gander_as_bytes(char to[LONGEST_PATH], const wide *path);
const char *gander_checked(const char *path);
/* 0: gander knows that there is no such file. */
int gander_describe(const char *path, struct stat *to);

/* One handle more, or one less. */
void gander_share(struct mapping *mapping);
void gander_release(struct mapping *mapping);
/* 0: whether any file is. */
int gander_is_mapped(uint64_t file);

/* The functions of the system that the C library uses. */
struct place;
FUNCTION(int, CloseHandle)(void *handle);
FUNCTION(int, DuplicateHandle)(void *from, void *handle, void *into, void **to, uint32_t access, int is_inherited, uint32_t options);
FUNCTION(int, ReadFile)(void *handle, void *to, uint32_t size, uint32_t *done, struct place *place);
FUNCTION(int, WriteFile)(void *handle, const void *from, uint32_t size, uint32_t *done, struct place *place);
FUNCTION(int, SetFilePointerEx)(void *handle, int64_t distance, int64_t *to, uint32_t from);
FUNCTION(int, GetFileSizeEx)(void *handle, int64_t *to);
FUNCTION(int, SetEndOfFile)(void *handle);
FUNCTION(int, FlushFileBuffers)(void *handle);
FUNCTION(int, DeleteFileA)(const char *path);
FUNCTION(int, DeleteFileW)(const wide *path);
FUNCTION(int, MoveFileA)(const char *from, const char *to);
FUNCTION(int, MoveFileW)(const wide *from, const wide *to);
/* What this process is for these functions. */
#define THIS_PROCESS ((void *)-1)

enum { FROM_1601 = 11644473600, TICKS = 10000000 };
