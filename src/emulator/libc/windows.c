/*
 * Functions of the C library and of the system of Windows, for programs that import them. `windows_malloc` is what `malloc` is for such a program.
 * They take their arguments as Windows gives them, and most of them then call musl. They are made from what the manuals of Microsoft say.
 * What needs a real system, such as files and windows, is not here: the program stops at the call.
 */
#define _GNU_SOURCE
#include <ctype.h>
#include <errno.h>
#include <malloc.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/mman.h>
#include <time.h>

#define FUNCTION(type, name) __attribute__((ms_abi)) type windows_##name
/* The program can use it with another name too. */
#define ALSO(other, name) extern __typeof(windows_##name) windows_##other __attribute__((alias("windows_" #name)));
/* The emulator does these itself, as for a program of Linux, so they stop at the exact byte that is wrong. */
#define SIMULATED(name) extern __typeof(name) simulated_##name __asm__("gander_" #name);
SIMULATED(memcpy) SIMULATED(memset) SIMULATED(memcmp) SIMULATED(memchr) SIMULATED(strlen) SIMULATED(strnlen) SIMULATED(strcmp) SIMULATED(strncmp)
SIMULATED(strcpy) SIMULATED(strncpy) SIMULATED(strcat) SIMULATED(strncat) SIMULATED(strchr) SIMULATED(strrchr) SIMULATED(strdup)

/* A letter of UTF-16, and `long`, which has 4 bytes. */
typedef uint16_t wide;
typedef int32_t small;

/*
 * Memory. Nothing made the heaps, and all of them are the one of the emulator.
 */
#define HEAP ((void *)0x10000)
enum { HEAP_ZERO = 8, HEAP_IN_PLACE = 16, LOCAL_ZERO = 0x40 };

static void *resize(void *old, size_t size, int zero) {
	size_t before = old ? malloc_usable_size(old) : 0;
	char *made = realloc(old, size);
	if (made && zero && size > before) simulated_memset(made + before, 0, size - before);
	return made;
}

FUNCTION(void *, malloc)(size_t size) { return malloc(size); }
FUNCTION(void *, calloc)(size_t count, size_t size) { return calloc(count, size); }
FUNCTION(void *, realloc)(void *old, size_t size) {
	if (old && !size) return free(old), (void *)0;
	return realloc(old, size);
}
FUNCTION(void, free)(void *at) { free(at); }
FUNCTION(size_t, _msize)(void *at) { return malloc_usable_size(at); }
FUNCTION(void *, _aligned_malloc)(size_t size, size_t alignment) { return memalign(alignment, size); }
/* In a build to debug, the C library also gets what the memory is for, and where the code asks for it. */
FUNCTION(void *, _malloc_dbg)(size_t size, int kind, const char *file, int line) { return malloc(size); }
FUNCTION(void *, _calloc_dbg)(size_t count, size_t size, int kind, const char *file, int line) { return calloc(count, size); }
FUNCTION(void *, _realloc_dbg)(void *old, size_t size, int kind, const char *file, int line) { return windows_realloc(old, size); }
FUNCTION(void, _free_dbg)(void *at, int kind) { free(at); }
FUNCTION(size_t, _msize_dbg)(void *at, int kind) { return malloc_usable_size(at); }
ALSO(_malloc_base, malloc) ALSO(_calloc_base, calloc) ALSO(_realloc_base, realloc) ALSO(_free_base, free) ALSO(_aligned_free, free)

FUNCTION(void *, GetProcessHeap)(void) { return HEAP; }
FUNCTION(void *, HeapAlloc)(void *heap, uint32_t flags, size_t size) { return flags & HEAP_ZERO ? calloc(1, size) : malloc(size); }
FUNCTION(void *, HeapReAlloc)(void *heap, uint32_t flags, void *old, size_t size) {
	if (flags & HEAP_IN_PLACE) return size > malloc_usable_size(old) ? 0 : old;
	return resize(old, size, flags & HEAP_ZERO);
}
FUNCTION(int, HeapFree)(void *heap, uint32_t flags, void *at) { return free(at), 1; }
FUNCTION(size_t, HeapSize)(void *heap, uint32_t flags, void *at) { return malloc_usable_size(at); }
FUNCTION(void *, LocalAlloc)(uint32_t flags, size_t size) { return flags & LOCAL_ZERO ? calloc(1, size) : malloc(size); }
FUNCTION(void *, LocalFree)(void *at) { return free(at), (void *)0; }
ALSO(GlobalAlloc, LocalAlloc) ALSO(GlobalFree, LocalFree) ALSO(RtlAllocateHeap, HeapAlloc) ALSO(RtlFreeHeap, HeapFree)
FUNCTION(void *, CoTaskMemAlloc)(size_t size) { return malloc(size); }
FUNCTION(void, CoTaskMemFree)(void *at) { free(at); }

/* What the program can do with some pages, in the numbers of Windows and in the ones of mmap. */
enum { PAGE = 0x1000, GUARD = 0x100, NO_ACCESS = 1 };
static const struct { uint8_t windows, bits; } accesses[] = {
	{NO_ACCESS, PROT_NONE}, {2, PROT_READ}, {4, PROT_READ | PROT_WRITE}, {0x10, PROT_EXEC}, {0x20, PROT_READ | PROT_EXEC}, {0x40, PROT_READ | PROT_WRITE | PROT_EXEC},
	{8, PROT_READ | PROT_WRITE}, {0x80, PROT_READ | PROT_WRITE | PROT_EXEC}, // each process gets its own copy
};
enum { COPY_OF_ALL = 0x80, ACCESSES = sizeof accesses / sizeof *accesses };
/* -1: Windows has no such number. */
static int bits_of(uint32_t access) {
	for (int i = 0; i < ACCESSES; i++) if (accesses[i].windows == (access & 0xff)) return access & GUARD ? PROT_NONE : accesses[i].bits;
	return -1;
}
static uint32_t access_of(uint64_t bits) {
	for (int i = 0; i < ACCESSES; i++) if (accesses[i].bits == bits) return accesses[i].windows;
	return NO_ACCESS;
}

/* The emulator knows what memory there is. `origin`: where the memory starts that the program got at once. 0: there is nothing, until `end`. */
struct memory { char *origin, *start, *end; uint64_t bits, first_bits; };
extern int gander_memory_at(const void *at, struct memory *to);
#define PAGE_OF(at) ((char *)((uintptr_t)(at) & -PAGE))
#define END_OF_PAGES(at) PAGE_OF((char *)(at) + PAGE - 1)

enum { COMMIT = 0x1000, RESERVE = 0x2000, FREE = 0x10000, DECOMMIT = 0x4000, RELEASE = 0x8000, BAD_ADDRESS = 487, BAD_PARAMETER = 87, NO_PLACE = 8, NO_POINTER = 998 };
static void *failed(uint32_t error);

/* All these pages are of the same memory. */
static int is_one(char *start, char *end, struct memory *found) {
	struct memory last;
	return gander_memory_at(start, found) && gander_memory_at(end - 1, &last) && start < end && last.origin == found->origin;
}

FUNCTION(void *, VirtualAlloc)(void *at, size_t size, uint32_t how, uint32_t access) {
	int bits = bits_of(access);
	if (bits < 0 || !size || !(how & (COMMIT | RESERVE))) return failed(BAD_PARAMETER);
	if (at && !(how & RESERVE)) {
		struct memory found;
		char *start = PAGE_OF(at), *end = END_OF_PAGES((char *)at + size);
		return is_one(start, end, &found) && !mprotect(start, end - start, bits) ? start : failed(BAD_ADDRESS);
	}
	if (at) return failed(BAD_ADDRESS); // there is no place to choose
	void *made = mmap(0, size, how & COMMIT ? bits : PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	return made == MAP_FAILED ? failed(NO_PLACE) : made;
}
FUNCTION(int, VirtualFree)(void *at, size_t size, uint32_t how) {
	struct memory found;
	if (how != RELEASE && how != DECOMMIT || how == RELEASE && size) return failed(BAD_PARAMETER), 0;
	if (!gander_memory_at(at, &found) || how == RELEASE && found.origin != at) return failed(BAD_ADDRESS), 0;
	char *start = PAGE_OF(at), *end = size ? END_OF_PAGES((char *)at + size) : 0;
	if (!end) for (struct memory next = found; end = next.end, gander_memory_at(end, &next) && next.origin == found.origin;) {}
	if (how == RELEASE) return munmap(start, end - start), 1;
	if (!is_one(start, end, &found)) return failed(BAD_ADDRESS), 0;
	mprotect(start, end - start, PROT_READ | PROT_WRITE); // the program finds zeros when it asks for them again
	simulated_memset(start, 0, end - start);
	return mprotect(start, end - start, PROT_NONE), 1;
}
FUNCTION(int, VirtualProtect)(void *at, size_t size, uint32_t access, uint32_t *before) {
	struct memory found;
	int bits = bits_of(access);
	char *start = PAGE_OF(at), *end = END_OF_PAGES((char *)at + size);
	if (bits < 0) return failed(BAD_PARAMETER), 0;
	if (!before) return failed(NO_POINTER), 0;
	if (!gander_memory_at(start, &found) || mprotect(start, end - start, bits)) return failed(BAD_ADDRESS), 0;
	return *before = access_of(found.bits), 1;
}

static char *image_with(const void *at);
struct region { void *start, *origin; uint32_t first_access; uint16_t part; size_t size; uint32_t state, access, type; };
FUNCTION(size_t, VirtualQuery)(const void *at, struct region *to, size_t size) {
	enum { OF_IMAGE = 0x1000000, OF_PROGRAM = 0x20000 };
	struct memory found;
	if (size < sizeof *to) return failed(24), 0;
	if ((uintptr_t)at >> 47) return failed(BAD_PARAMETER), 0;
	char *start = PAGE_OF(at), *image = image_with(at);
	int is_there = gander_memory_at(at, &found);
	*to = (struct region){.start = start, .size = END_OF_PAGES(found.end) - start, .state = FREE, .access = NO_ACCESS};
	if (is_there) {
		to->origin = image ? image : found.origin;
		to->first_access = image ? COPY_OF_ALL : access_of(found.first_bits);
		to->state = found.bits ? COMMIT : RESERVE;
		to->access = found.bits ? access_of(found.bits) : 0;
		to->type = image ? OF_IMAGE : OF_PROGRAM;
	}
	return sizeof *to;
}
FUNCTION(int, FlushInstructionCache)(void *process, const void *at, size_t size) { return 1; }

/* The files of the program that are in the memory. */
struct file { size_t moved; char *start; const char *name; };
extern struct { struct file *all; size_t count; } gander_files;
static uint32_t image_size(char *image) { return *(uint32_t *)(image + *(uint32_t *)(image + 60) + 80); }
static char *image_with(const void *at) {
	for (size_t i = 0; i < gander_files.count; i++) {
		char *start = gander_files.all[i].start;
		if ((char *)at >= start && (char *)at < start + image_size(start)) return start;
	}
	return 0;
}

/*
 * The state of the thread. There is only one, so a lock is always free.
 */
#define LAST_ERROR (*(uint32_t __seg_gs *)0x68)
#define DEBUGGED ((*(uint8_t * __seg_gs *)0x60)[2])

FUNCTION(uint32_t, GetLastError)(void) { return LAST_ERROR; }
FUNCTION(void, SetLastError)(uint32_t error) { LAST_ERROR = error; }
static void *failed(uint32_t error) { return LAST_ERROR = error, (void *)0; }
FUNCTION(int *, _errno)(void) { return &errno; }
FUNCTION(uint32_t, GetCurrentProcessId)(void) { return *(uint32_t __seg_gs *)0x40; }
FUNCTION(uint32_t, GetCurrentThreadId)(void) { return *(uint32_t __seg_gs *)0x48; }
FUNCTION(void *, GetCurrentProcess)(void) { return (void *)-1; }
FUNCTION(void *, GetCurrentThread)(void) { return (void *)-2; }
FUNCTION(int, IsDebuggerPresent)(void) { return DEBUGGED; }
FUNCTION(void *, EncodePointer)(void *pointer) { return pointer; }
ALSO(DecodePointer, EncodePointer)

FUNCTION(void, EnterCriticalSection)(void *lock) {}
FUNCTION(int, TryEnterCriticalSection)(void *lock) { return 1; }
FUNCTION(int, InitializeCriticalSectionAndSpinCount)(void *lock, uint32_t count) { return 1; }
FUNCTION(int, InitializeCriticalSectionEx)(void *lock, uint32_t count, uint32_t flags) { return 1; }
FUNCTION(void, InitializeSRWLock)(void **lock) { *lock = 0; }
ALSO(LeaveCriticalSection, EnterCriticalSection) ALSO(InitializeCriticalSection, EnterCriticalSection) ALSO(DeleteCriticalSection, EnterCriticalSection)
ALSO(AcquireSRWLockExclusive, EnterCriticalSection) ALSO(ReleaseSRWLockExclusive, EnterCriticalSection)
ALSO(AcquireSRWLockShared, EnterCriticalSection) ALSO(ReleaseSRWLockShared, EnterCriticalSection)
ALSO(WakeConditionVariable, EnterCriticalSection) ALSO(WakeAllConditionVariable, EnterCriticalSection)

/* The program never ends here, so what it wants to do then does not run. */
FUNCTION(int, atexit)(void *function) { return 0; }
FUNCTION(void *, _onexit)(void *function) { return function; }
FUNCTION(int, _register_onexit_function)(void *table, void *function) { return 0; }
ALSO(_crt_atexit, atexit)

/*
 * The start of a DLL, which prepares its variables before the program uses them. Nothing here needs the tables of what runs at the end, or the ones to
 * walk the stack, so the program only hears that they are kept.
 */
typedef void __attribute__((ms_abi)) starter(void);
typedef int __attribute__((ms_abi)) checked_starter(void);
FUNCTION(void, _initterm)(starter **at, starter **end) {
	for (; at < end; at++) if (*at) (*at)();
}
FUNCTION(int, _initterm_e)(checked_starter **at, checked_starter **end) {
	int error = 0;
	for (; !error && at < end; at++) if (*at) error = (*at)();
	return error;
}
ALSO(_initialize_onexit_table, atexit) ALSO(_configure_narrow_argv, atexit) ALSO(_initialize_narrow_environment, atexit) ALSO(__dllonexit, _onexit)
ALSO(_lock, EnterCriticalSection) ALSO(_unlock, EnterCriticalSection)
FUNCTION(int, DisableThreadLibraryCalls)(void *library) { return 1; }
FUNCTION(int, RtlAddFunctionTable)(void *table, uint32_t count, uint64_t base) { return 1; }
FUNCTION(void, InitializeSListHead)(uint64_t *head) { head[0] = head[1] = 0; }

/*
 * The clock, which is the one of the emulator, and the computer.
 */
enum { TICKS = 10000000 }; // in a second
#define FROM_1601 116444736000000000ull

static uint64_t ticks(clockid_t clock) {
	struct timespec now;
	clock_gettime(clock, &now);
	return now.tv_sec * (uint64_t)TICKS + now.tv_nsec / 100;
}
FUNCTION(void, GetSystemTimeAsFileTime)(uint64_t *time) { *time = ticks(CLOCK_REALTIME) + FROM_1601; }
FUNCTION(int, QueryPerformanceCounter)(uint64_t *count) { return *count = ticks(CLOCK_MONOTONIC), 1; }
FUNCTION(int, QueryPerformanceFrequency)(uint64_t *count) { return *count = TICKS, 1; }
FUNCTION(uint64_t, GetTickCount64)(void) { return ticks(CLOCK_MONOTONIC) / (TICKS / 1000); }
FUNCTION(uint32_t, GetTickCount)(void) { return windows_GetTickCount64(); }
FUNCTION(int64_t, _time64)(int64_t *to) {
	int64_t now = time(0);
	return to ? *to = now : now;
}
ALSO(time, _time64) ALSO(GetSystemTimePreciseAsFileTime, GetSystemTimeAsFileTime)
/* Nobody else runs, so nothing changes while the program waits. */
FUNCTION(void, Sleep)(uint32_t milliseconds) {}

struct computer { uint16_t processor, reserved; uint32_t page; uint64_t first, last, mask; uint32_t count, type, block; uint16_t level, revision; };
FUNCTION(void, GetSystemInfo)(struct computer *to) {
	*to = (struct computer){.processor = 9, .page = 0x1000, .first = 0x10000, .last = 0x7ffffffeffff, .mask = 1, .count = 1, .type = 8664, .block = 0x10000, .level = 6};
}
ALSO(GetNativeSystemInfo, GetSystemInfo)

/* The features that one bit of `cpuid` tells, by their number in Windows. The system also has to know AVX, and this one does not. */
enum { IN_EBX, IN_ECX, IN_EDX, ALWAYS_THERE };
static const struct { uint32_t leaf; uint8_t in, bit; } features[] = {
	[2] = {1, IN_EDX, 8}, [3] = {1, IN_EDX, 23}, [6] = {1, IN_EDX, 25}, [7] = {0x80000001, IN_EDX, 31}, [8] = {1, IN_EDX, 4}, [9] = {1, ALWAYS_THERE},
	[10] = {1, IN_EDX, 26}, [12] = {0x80000001, IN_EDX, 20}, [13] = {1, IN_ECX, 0}, [14] = {1, IN_ECX, 13}, [17] = {1, IN_ECX, 27}, [22] = {7, IN_EBX, 0},
	[23] = {1, ALWAYS_THERE}, [28] = {1, IN_ECX, 30}, [32] = {0x80000001, IN_EDX, 27}, [33] = {7, IN_ECX, 22}, [36] = {1, IN_ECX, 9}, [37] = {1, IN_ECX, 19},
	[38] = {1, IN_ECX, 20}, [42] = {7, IN_EBX, 9}, [60] = {7, IN_EBX, 8},
};
FUNCTION(int, IsProcessorFeaturePresent)(uint32_t feature) {
	if (feature >= sizeof features / sizeof *features || !features[feature].leaf) return 0;
	uint32_t said[4], leaf = features[feature].leaf;
	__asm__("cpuid" : "+a"(leaf), "=b"(said[IN_EBX]), "=c"(said[IN_ECX]), "=d"(said[IN_EDX]) : "c"(0));
	return features[feature].in == ALWAYS_THERE || said[features[feature].in] >> features[feature].bit & 1;
}

/*
 * Bytes and texts. Those with `_s` get the size of the memory, and give an error when it is too small.
 */
enum { BAD_ARGUMENT = 22, TOO_SMALL = 34, STRUNCATE = 80 };
#define TRUNCATE ((size_t)-1)

FUNCTION(void *, memcpy)(void *to, const void *from, size_t size) { return simulated_memcpy(to, from, size); }
ALSO(memmove, memcpy) ALSO(RtlMoveMemory, memcpy) ALSO(RtlCopyMemory, memcpy)
FUNCTION(void *, memset)(void *to, int byte, size_t size) { return simulated_memset(to, byte, size); }
FUNCTION(void, RtlZeroMemory)(void *to, size_t size) { simulated_memset(to, 0, size); }
/* The ones that compare give -1, 0 or 1 here, and the difference of the two letters in glibc. */
static int sign_of(int result) { return (result > 0) - (result < 0); }
FUNCTION(int, memcmp)(const void *a, const void *b, size_t size) { return sign_of(simulated_memcmp(a, b, size)); }
FUNCTION(void *, memchr)(const void *at, int byte, size_t size) { return simulated_memchr(at, byte, size); }
FUNCTION(int, memcpy_s)(void *to, size_t room, const void *from, size_t size) {
	if (!size) return 0;
	if (!to) return BAD_ARGUMENT;
	if (from && size <= room) return simulated_memcpy(to, from, size), 0;
	simulated_memset(to, 0, room);
	return from ? TOO_SMALL : BAD_ARGUMENT;
}
FUNCTION(int, memmove_s)(void *to, size_t room, const void *from, size_t size) {
	if (!size) return 0;
	if (!to || !from) return BAD_ARGUMENT;
	return size > room ? TOO_SMALL : (simulated_memcpy(to, from, size), 0);
}

FUNCTION(size_t, strlen)(const char *text) { return simulated_strlen(text); }
FUNCTION(size_t, strnlen)(const char *text, size_t limit) { return simulated_strnlen(text, limit); }
FUNCTION(int, strcmp)(const char *a, const char *b) { return sign_of(simulated_strcmp(a, b)); }
FUNCTION(int, strncmp)(const char *a, const char *b, size_t limit) { return sign_of(simulated_strncmp(a, b, limit)); }
FUNCTION(char *, strcpy)(char *to, const char *from) { return simulated_strcpy(to, from); }
FUNCTION(char *, strncpy)(char *to, const char *from, size_t size) { return simulated_strncpy(to, from, size); }
FUNCTION(char *, strcat)(char *to, const char *from) { return simulated_strcat(to, from); }
FUNCTION(char *, strncat)(char *to, const char *from, size_t limit) { return simulated_strncat(to, from, limit); }
FUNCTION(char *, strchr)(const char *text, int letter) { return simulated_strchr(text, letter); }
FUNCTION(char *, strrchr)(const char *text, int letter) { return simulated_strrchr(text, letter); }
FUNCTION(char *, strstr)(const char *text, const char *part) { return strstr(text, part); }
FUNCTION(char *, strpbrk)(const char *text, const char *letters) { return strpbrk(text, letters); }
FUNCTION(size_t, strspn)(const char *text, const char *letters) { return strspn(text, letters); }
FUNCTION(size_t, strcspn)(const char *text, const char *letters) { return strcspn(text, letters); }
FUNCTION(char *, strtok)(char *text, const char *letters) { return strtok(text, letters); }
FUNCTION(char *, strtok_s)(char *text, const char *letters, char **rest) { return strtok_r(text, letters, rest); }
FUNCTION(char *, _strdup)(const char *text) { return text ? simulated_strdup(text) : 0; }
FUNCTION(int, _stricmp)(const char *a, const char *b) { return strcasecmp(a, b); }
FUNCTION(int, _strnicmp)(const char *a, const char *b, size_t limit) { return strncasecmp(a, b, limit); }
ALSO(strdup, _strdup) ALSO(stricmp, _stricmp) ALSO(strnicmp, _strnicmp) ALSO(lstrcpyA, strcpy) ALSO(lstrcatA, strcat)
FUNCTION(int, lstrlenA)(const char *text) { return text ? simulated_strlen(text) : 0; }

/* Puts a text after the `used` letters that are there. */
static int add_text(char *to, size_t room, size_t used, const char *from, size_t limit) {
	if (!to || !room) return BAD_ARGUMENT;
	size_t size = from ? simulated_strnlen(from, limit < room - used ? limit : room - used) : 0; // it reads no more than what fits
	int is_cut = limit == TRUNCATE && size >= room - used;
	if (is_cut) size = room - used - 1;
	if (!from || used + size >= room) return *to = 0, from ? TOO_SMALL : BAD_ARGUMENT;
	simulated_memcpy(to + used, from, size);
	to[used + size] = 0;
	return is_cut ? STRUNCATE : 0;
}
static int append_text(char *to, size_t room, const char *from, size_t limit) {
	size_t used = to ? simulated_strnlen(to, room) : 0;
	return to && used == room ? BAD_ARGUMENT : add_text(to, room, used, from, limit);
}
FUNCTION(int, strncpy_s)(char *to, size_t room, const char *from, size_t limit) { return add_text(to, room, 0, from, limit); }
FUNCTION(int, strcpy_s)(char *to, size_t room, const char *from) { return add_text(to, room, 0, from, TRUNCATE - 1); }
FUNCTION(int, strncat_s)(char *to, size_t room, const char *from, size_t limit) { return append_text(to, room, from, limit); }
FUNCTION(int, strcat_s)(char *to, size_t room, const char *from) { return append_text(to, room, from, TRUNCATE - 1); }

static size_t length_of(const wide *text, size_t limit) {
	size_t size = 0;
	while (size < limit && text[size]) size++;
	return size;
}
static wide lower(wide letter) { return letter >= 'A' && letter <= 'Z' ? letter + 32 : letter; }
static int compare(const wide *a, const wide *b, size_t limit, int any_case) {
	for (; limit; limit--, a++, b++) {
		int one = any_case ? lower(*a) : *a, other = any_case ? lower(*b) : *b;
		if (one != other) return one < other ? -1 : 1;
		if (!one) break;
	}
	return 0;
}
static wide *copy(wide *to, const wide *from, size_t size) {
	simulated_memcpy(to, from, size * sizeof *to);
	return to;
}
#define ALL ((size_t)-1)
FUNCTION(size_t, wcslen)(const wide *text) { return length_of(text, ALL); }
FUNCTION(size_t, wcsnlen)(const wide *text, size_t limit) { return length_of(text, limit); }
FUNCTION(int, wcscmp)(const wide *a, const wide *b) { return compare(a, b, ALL, 0); }
FUNCTION(int, wcsncmp)(const wide *a, const wide *b, size_t limit) { return compare(a, b, limit, 0); }
FUNCTION(int, _wcsicmp)(const wide *a, const wide *b) { return compare(a, b, ALL, 1); }
FUNCTION(int, _wcsnicmp)(const wide *a, const wide *b, size_t limit) { return compare(a, b, limit, 1); }
FUNCTION(wide *, wcscpy)(wide *to, const wide *from) { return copy(to, from, length_of(from, ALL) + 1); }
FUNCTION(wide *, wcsncpy)(wide *to, const wide *from, size_t size) {
	size_t used = length_of(from, size);
	copy(to, from, used);
	simulated_memset(to + used, 0, (size - used) * sizeof *to);
	return to;
}
FUNCTION(wide *, wcscat)(wide *to, const wide *from) {
	copy(to + length_of(to, ALL), from, length_of(from, ALL) + 1);
	return to;
}
FUNCTION(wide *, wcschr)(const wide *text, wide letter) {
	for (;; text++) if (*text == letter) return (wide *)text; else if (!*text) return 0;
}
FUNCTION(wide *, wcsrchr)(const wide *text, wide letter) {
	for (size_t i = length_of(text, ALL) + 1; i--;) if (text[i] == letter) return (wide *)text + i;
	return 0;
}
FUNCTION(wide *, wcsstr)(const wide *text, const wide *part) {
	size_t size = length_of(part, ALL);
	for (;; text++) if (!compare(text, part, size, 0)) return (wide *)text; else if (!*text) return 0;
}
FUNCTION(wide *, _wcsdup)(const wide *text) {
	size_t size = text ? length_of(text, ALL) + 1 : 0;
	wide *made = text ? malloc(size * sizeof *made) : 0;
	return made ? copy(made, text, size) : 0;
}
FUNCTION(int, lstrlenW)(const wide *text) { return text ? length_of(text, ALL) : 0; }
ALSO(lstrcpyW, wcscpy) ALSO(lstrcatW, wcscat)

/*
 * Letters and numbers.
 */
#define OF_LETTER(name) FUNCTION(int, name)(int letter) { return name(letter); }
OF_LETTER(isalpha) OF_LETTER(isdigit) OF_LETTER(isalnum) OF_LETTER(isxdigit) OF_LETTER(isspace) OF_LETTER(isupper) OF_LETTER(islower) OF_LETTER(ispunct)
OF_LETTER(isprint) OF_LETTER(isgraph) OF_LETTER(iscntrl) OF_LETTER(tolower) OF_LETTER(toupper)

FUNCTION(small, strtol)(const char *text, char **end, int base) {
	int before = errno;
	errno = 0;
	long found = strtol(text, end, base);
	if (found != (small)found) return errno = ERANGE, found < 0 ? INT32_MIN : INT32_MAX;
	if (errno != ERANGE) errno = before;
	return found;
}
FUNCTION(uint32_t, strtoul)(const char *text, char **end, int base) {
	int before = errno;
	errno = 0;
	unsigned long found = strtoul(text, end, base), size = (long)found < 0 && !errno ? -found : found;
	if (size > UINT32_MAX) return errno = ERANGE, UINT32_MAX;
	if (errno != ERANGE) errno = before;
	return found;
}
FUNCTION(long long, strtoll)(const char *text, char **end, int base) {
	int before = errno;
	errno = 0;
	long long found = strtoll(text, end, base);
	if (errno != ERANGE) errno = before;
	return found;
}
FUNCTION(unsigned long long, strtoull)(const char *text, char **end, int base) {
	int before = errno;
	errno = 0;
	unsigned long long found = strtoull(text, end, base);
	if (errno != ERANGE) errno = before;
	return found;
}
FUNCTION(double, strtod)(const char *text, char **end) { return strtod(text, end); }
FUNCTION(float, strtof)(const char *text, char **end) { return strtof(text, end); }
FUNCTION(double, atof)(const char *text) { return atof(text); }
FUNCTION(int, atoi)(const char *text) { return windows_strtol(text, 0, 10); }
FUNCTION(long long, atoll)(const char *text) { return windows_strtoll(text, 0, 10); }
FUNCTION(int, abs)(int value) { return abs(value); }
ALSO(_strtoi64, strtoll) ALSO(_strtoui64, strtoull) ALSO(atol, atoi) ALSO(_atoi64, atoll) ALSO(labs, abs)

static uint32_t random_state = 1;
FUNCTION(void, srand)(unsigned seed) { random_state = seed; }
FUNCTION(int, rand)(void) {
	random_state = random_state * 214013 + 2531011;
	return random_state >> 16 & 0x7fff;
}
/* The one of Windows gives other numbers each time. Here they are the same in each run, and `srand` does not change them. */
FUNCTION(int, rand_s)(unsigned *to) {
	static unsigned state = 1;
	return to ? (*to = state = state * 1664525 + 1013904223), 0 : BAD_ARGUMENT;
}

#define OF_NUMBER(name) FUNCTION(double, name)(double x) { return name(x); } FUNCTION(float, name##f)(float x) { return name##f(x); }
#define OF_NUMBERS(name) FUNCTION(double, name)(double x, double y) { return name(x, y); } FUNCTION(float, name##f)(float x, float y) { return name##f(x, y); }
OF_NUMBER(sqrt) OF_NUMBER(floor) OF_NUMBER(ceil) OF_NUMBER(fabs) OF_NUMBER(round) OF_NUMBER(trunc) OF_NUMBER(exp) OF_NUMBER(log) OF_NUMBER(log2) OF_NUMBER(log10)
OF_NUMBER(sin) OF_NUMBER(cos) OF_NUMBER(tan) OF_NUMBER(asin) OF_NUMBER(acos) OF_NUMBER(atan) OF_NUMBER(sinh) OF_NUMBER(cosh) OF_NUMBER(tanh)
OF_NUMBERS(pow) OF_NUMBERS(fmod) OF_NUMBERS(atan2)

typedef int __attribute__((ms_abi)) comparison(const void *, const void *);
static int with_comparison(const void *a, const void *b, void *function) { return ((comparison *)function)(a, b); }
FUNCTION(void, qsort)(void *all, size_t count, size_t size, comparison *function) { qsort_r(all, count, size, with_comparison, function); }
FUNCTION(void *, bsearch)(const void *wanted, const void *all, size_t count, size_t size, comparison *function) {
	for (const char *start = all; count;) {
		const char *middle = start + count / 2 * size;
		int order = function(wanted, middle);
		if (!order) return (void *)middle;
		if (order > 0) start = middle + size;
		count = order > 0 ? count - count / 2 - 1 : count / 2;
	}
	return 0;
}
