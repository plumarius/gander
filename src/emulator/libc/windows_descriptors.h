/*
 * What the C library of Windows makes on top of the handles of the system: the numbers of `_open`, and the streams of `fopen`.
 */
#include "windows_files.h"

struct descriptor {
	/* null: nothing has this number. */
	void *handle;
	/* Whether the ends of the lines have two letters in the file, and whether each write goes to its end. */
	uint8_t is_text, appends;
	/* It read a Ctrl-Z in a text. */
	uint8_t is_ended;
};
/* 0: the program has the error. */
struct descriptor *gander_descriptor(int number);
/* Gives the last error of the system to the program as `errno`. It is always -1. */
int gander_error(void);

enum { ONLY_READS = 0, ONLY_WRITES = 1, BOTH = 2, APPENDING = 8, CREATING = 0x100, EMPTYING = 0x200, ONLY_NEW = 0x400, TEXT = 0x4000, BINARY = 0x8000 };
/* How others can open the file. SAFE: as `fopen_s` does. */
enum { SAFE = 0x80, ALONE = 0x10, NO_WRITING = 0x20, NO_READING = 0x30, SHARED = 0x40 };
int gander_open_descriptor(const char *path, int flags, int sharing, int permissions);
FUNCTION(int, _read)(int number, void *to, uint32_t size);
FUNCTION(int, _write)(int number, const void *from, uint32_t size);
FUNCTION(int64_t, _lseeki64)(int number, int64_t distance, int from);
FUNCTION(int64_t, _telli64)(int number);
FUNCTION(int, _close)(int number);
FUNCTION(int, _dup2)(int number, int to);
FUNCTION(int, _isatty)(int number);

/* What the program has as a FILE, where there is no memory. Some programs compute it: this is how far the next one is in msvcrt.dll. */
#define STREAM(number) ((void *)(0x7f4100000000 + (number) * 48))
/* 0: it is not all there. */
int gander_put(void *file, const char *text, size_t size);
