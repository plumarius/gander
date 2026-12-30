/*
 * Functions of the C library and of the system of Windows, for programs that import them. `windows_malloc` is what `malloc` is for such a program.
 * They take their arguments as Windows gives them, and most of them then call musl. They are made from what the manuals of Microsoft say.
 * What needs a real system, such as windows and the network, is not here: the program stops at the call. Files are in windows_files.c and the ones next to it.
 */
#include "windows.h"
#include <ctype.h>
#include <errno.h>
#include <malloc.h>
#include <math.h>
#include <stdio.h>
#include <strings.h>
#include <time.h>

/* The errors of the C library, as `errno` has them. */
enum { BAD_ARGUMENT = 22, TOO_SMALL = 34, STRUNCATE = 80 };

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
FUNCTION(void *, HeapCreate)(uint32_t flags, size_t first, size_t most) { return HEAP; }
FUNCTION(int, HeapSetInformation)(void *heap, int what, void *from, size_t size) { return 1; }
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

/*
 * The state of the thread. There is only one, so a lock is always free.
 */
#define DEBUGGED ((*(uint8_t * __seg_gs *)0x60)[2])

FUNCTION(uint32_t, GetLastError)(void) { return LAST_ERROR; }
FUNCTION(void, SetLastError)(uint32_t error) { LAST_ERROR = error; }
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
ALSO(InitializeConditionVariable, InitializeSRWLock)
ALSO(LeaveCriticalSection, EnterCriticalSection) ALSO(InitializeCriticalSection, EnterCriticalSection) ALSO(DeleteCriticalSection, EnterCriticalSection)
ALSO(AcquireSRWLockExclusive, EnterCriticalSection) ALSO(ReleaseSRWLockExclusive, EnterCriticalSection)
ALSO(AcquireSRWLockShared, EnterCriticalSection) ALSO(ReleaseSRWLockShared, EnterCriticalSection)
ALSO(WakeConditionVariable, EnterCriticalSection) ALSO(WakeAllConditionVariable, EnterCriticalSection)

/* Runs the function only the first time. When it gives 0, the next call tries again. */
typedef int __attribute__((ms_abi)) first_time(void **once, void *argument, void **result);
FUNCTION(int, InitOnceExecuteOnce)(void **once, first_time *function, void *argument, void **result) {
	enum { DONE = 2 }; // the program can keep an address, whose two lowest bits are free
	void *made = 0;
	if (!*once) {
		if (!function(once, argument, &made)) return 0;
		*once = (void *)((uintptr_t)made | DONE);
	}
	if (result) *result = (void *)((uintptr_t)*once & ~3);
	return 1;
}

/* Nobody listens to the events of the program. */
FUNCTION(uint32_t, EventRegister)(const void *who, void *when_someone_listens, void *context, uint64_t *handle) { return *handle = 1, 0; }
FUNCTION(uint32_t, EventUnregister)(uint64_t handle) { return 0; }
ALSO(EventWrite, EventUnregister) ALSO(EventWriteTransfer, EventUnregister) ALSO(EventSetInformation, EventUnregister)
ALSO(EtwEventRegister, EventRegister) ALSO(EtwEventUnregister, EventUnregister) ALSO(EtwEventWrite, EventUnregister) ALSO(EtwEventWriteTransfer, EventUnregister)
ALSO(EtwEventSetInformation, EventUnregister)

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
ALSO(_lock_locales, EnterCriticalSection) ALSO(_unlock_locales, EnterCriticalSection)
FUNCTION(int, DisableThreadLibraryCalls)(void *library) { return 1; }
FUNCTION(int, RtlAddFunctionTable)(void *table, uint32_t count, uint64_t base) { return 1; }
FUNCTION(void, InitializeSListHead)(uint64_t *head) { head[0] = head[1] = 0; }

/*
 * The variables of the thread that a program asks for while it runs. The code can read the first ones without a call, in the TEB.
 */
enum { TLS_COUNT = 64, FLS_COUNT = 128 };
#define TLS ((void **)(*(char * __seg_gs *)0x30 + 0x1480))
typedef void __attribute__((ms_abi)) at_end(void *);
static struct { char is_used; void *value; at_end *end; } fibers[FLS_COUNT];
static char tls_used[TLS_COUNT];

FUNCTION(uint32_t, TlsAlloc)(void) {
	for (uint32_t i = 0; i < TLS_COUNT; i++) if (!tls_used[i]) return tls_used[i] = 1, TLS[i] = 0, i;
	return failed(NO_PLACE), -1;
}
FUNCTION(void *, TlsGetValue)(uint32_t i) { return i < TLS_COUNT ? LAST_ERROR = 0, TLS[i] : failed(BAD_PARAMETER); }
FUNCTION(int, TlsSetValue)(uint32_t i, void *value) { return i < TLS_COUNT ? TLS[i] = value, 1 : (failed(BAD_PARAMETER), 0); }
FUNCTION(int, TlsFree)(uint32_t i) { return i < TLS_COUNT && tls_used[i] ? tls_used[i] = 0, 1 : (failed(BAD_PARAMETER), 0); }
FUNCTION(uint32_t, FlsAlloc)(at_end *end) {
	for (uint32_t i = 1; i < FLS_COUNT; i++) if (!fibers[i].is_used) return fibers[i].is_used = 1, fibers[i].value = 0, fibers[i].end = end, i;
	return failed(NO_PLACE), -1;
}
FUNCTION(void *, FlsGetValue)(uint32_t i) { return i < FLS_COUNT && fibers[i].is_used ? LAST_ERROR = 0, fibers[i].value : failed(BAD_PARAMETER); }
/* This one leaves the last error as it is. */
FUNCTION(void *, FlsGetValue2)(uint32_t i) { return i < FLS_COUNT && fibers[i].is_used ? fibers[i].value : 0; }
FUNCTION(int, FlsSetValue)(uint32_t i, void *value) { return i < FLS_COUNT && fibers[i].is_used ? fibers[i].value = value, 1 : (failed(BAD_PARAMETER), 0); }
FUNCTION(int, FlsFree)(uint32_t i) {
	if (i >= FLS_COUNT || !fibers[i].is_used) return failed(BAD_PARAMETER), 0;
	if (fibers[i].end && fibers[i].value) fibers[i].end(fibers[i].value);
	return fibers[i].is_used = 0, 1;
}

/* The environment is empty, as for a program of Linux. */
FUNCTION(uint32_t, GetEnvironmentVariableA)(const void *name, void *to, uint32_t size) { return failed(NO_VARIABLE), 0; }
ALSO(GetEnvironmentVariableW, GetEnvironmentVariableA)
FUNCTION(void *, getenv)(const void *name) { return 0; }
ALSO(_wgetenv, getenv)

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
/* The parts of a time in UTC, from 1970 to the year 3000. */
struct parts { int all[9]; };
FUNCTION(int, _gmtime64_s)(struct parts *to, const int64_t *from) {
	enum { LAST_YEAR = 3000 - 1900 };
	struct tm made;
	if (to) *to = (struct parts){{-1, -1, -1, -1, -1, -1, -1, -1, -1}};
	if (!to || !from || *from < 0 || !gmtime_r(from, &made) || made.tm_year > LAST_YEAR) return errno = BAD_ARGUMENT;
	return *to = (struct parts){{made.tm_sec, made.tm_min, made.tm_hour, made.tm_mday, made.tm_mon, made.tm_year, made.tm_wday, made.tm_yday}}, 0;
}
FUNCTION(struct parts *, _gmtime64)(const int64_t *from) {
	static struct parts made;
	return windows__gmtime64_s(&made, from) ? 0 : &made;
}
/* Nobody else runs, so nothing changes while the program waits. */
FUNCTION(void, Sleep)(uint32_t milliseconds) {}

struct computer { uint16_t processor, reserved; uint32_t page; uint64_t first, last, mask; uint32_t count, type, block; uint16_t level, revision; };
FUNCTION(void, GetSystemInfo)(struct computer *to) {
	*to = (struct computer){.processor = 9, .page = 0x1000, .first = 0x10000, .last = 0x7ffffffeffff, .mask = 1, .count = 1, .type = 8664, .block = 0x10000, .level = 6};
}
ALSO(GetNativeSystemInfo, GetSystemInfo)
/* A program whose manifest does not name a newer Windows hears that it is Windows 8. */
struct version { uint32_t size, major, minor, build, platform; };
static int tell_version(struct version *to, size_t shortest) {
	if (to->size < shortest) return failed(NO_ROOM), 0;
	uint32_t size = to->size;
	simulated_memset(to, 0, size);
	return *to = (struct version){size, 6, 2, 9200, 2}, 1;
}
FUNCTION(int, GetVersionExA)(struct version *to) { return tell_version(to, 148); }
FUNCTION(int, GetVersionExW)(struct version *to) { return tell_version(to, 276); }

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
/* Those of Windows give other numbers each time. Here they are the same in each run, and `srand` does not change them. */
static unsigned next_number(void) {
	static unsigned state = 1;
	return state = state * 1664525 + 1013904223;
}
FUNCTION(int, rand_s)(unsigned *to) { return to ? (*to = next_number()), 0 : BAD_ARGUMENT; }
/* The other name is the one of RtlGenRandom in its library. */
FUNCTION(int, ProcessPrng)(uint8_t *to, size_t size) {
	while (size--) *to++ = next_number() >> 24;
	return 1;
}
FUNCTION(int, SystemFunction036)(void *to, uint32_t size) { return windows_ProcessPrng(to, size); }
FUNCTION(int, BCryptGenRandom)(void *provider, void *to, uint32_t size, uint32_t flags) { return windows_ProcessPrng(to, size), 0; }

#define OF_NUMBER(name) FUNCTION(double, name)(double x) { return name(x); } FUNCTION(float, name##f)(float x) { return name##f(x); }
#define OF_NUMBERS(name) FUNCTION(double, name)(double x, double y) { return name(x, y); } FUNCTION(float, name##f)(float x, float y) { return name##f(x, y); }
OF_NUMBER(sqrt) OF_NUMBER(floor) OF_NUMBER(ceil) OF_NUMBER(fabs) OF_NUMBER(round) OF_NUMBER(trunc) OF_NUMBER(exp) OF_NUMBER(log) OF_NUMBER(log2) OF_NUMBER(log10)
OF_NUMBER(sin) OF_NUMBER(cos) OF_NUMBER(tan) OF_NUMBER(asin) OF_NUMBER(acos) OF_NUMBER(atan) OF_NUMBER(sinh) OF_NUMBER(cosh) OF_NUMBER(tanh)
OF_NUMBERS(pow) OF_NUMBERS(fmod) OF_NUMBERS(atan2) OF_NUMBERS(nextafter)
FUNCTION(double, ldexp)(double x, int power) { return ldexp(x, power); }
FUNCTION(long long, llround)(double x) { return llround(x); }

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
