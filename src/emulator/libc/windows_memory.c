/*
 * The memory that a program for Windows asks the system for, in whole pages. They are made from what the manuals of Microsoft say.
 */
#include "windows.h"
#include <sys/mman.h>

/* What the program can do with some pages, in the numbers of Windows and in the ones of mmap. */
enum { PAGE = 0x1000, GUARD = 0x100, NO_ACCESS = 1 };
static const struct { uint8_t windows, bits; } accesses[] = {
	{NO_ACCESS, PROT_NONE}, {2, PROT_READ}, {4, PROT_READ | PROT_WRITE}, {0x10, PROT_EXEC}, {0x20, PROT_READ | PROT_EXEC}, {0x40, PROT_READ | PROT_WRITE | PROT_EXEC},
	{8, PROT_READ | PROT_WRITE}, {0x80, PROT_READ | PROT_WRITE | PROT_EXEC}, // each process gets its own copy
};
/* The program has the addresses, and no memory there. Only the emulator knows this one. */
enum { ONLY_ADDRESSES = 0x10 };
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
enum { END = 0x7fffffff0000 };
extern int gander_memory_at(const void *at, struct memory *to);
#define PAGE_OF(at) ((char *)((uintptr_t)(at) & -PAGE))
#define END_OF_PAGES(at) PAGE_OF((char *)(at) + PAGE - 1)

enum { COMMIT = 0x1000, RESERVE = 0x2000, FREE = 0x10000, DECOMMIT = 0x4000, RELEASE = 0x8000 };

/* All these pages are of the same memory. */
static int is_one(char *start, char *end, struct memory *found) {
	struct memory last;
	return gander_memory_at(start, found) && gander_memory_at(end - 1, &last) && start < end && last.origin == found->origin;
}

static int is_committed(char *start, char *end) {
	for (struct memory found; start < end; start = END_OF_PAGES(found.end)) if (!gander_memory_at(start, &found) || found.bits == ONLY_ADDRESSES) return 0;
	return 1;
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
	void *made = mmap(0, size, how & COMMIT ? bits : bits | ONLY_ADDRESSES, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	return made == MAP_FAILED ? failed(NO_PLACE) : made;
}
FUNCTION(int, VirtualFree)(void *at, size_t size, uint32_t how) {
	struct memory found;
	uint32_t view_access;
	if (gander_view_with(at, &view_access)) return gander_unknown(), 0; // it has functions of its own
	if (how != RELEASE && how != DECOMMIT || how == RELEASE && size) return failed(BAD_PARAMETER), 0;
	if (!gander_memory_at(at, &found) || how == RELEASE && found.origin != at) return failed(BAD_ADDRESS), 0;
	char *start = PAGE_OF(at), *end = size ? END_OF_PAGES((char *)at + size) : 0;
	if (!end) for (struct memory next = found; end = next.end, gander_memory_at(end, &next) && next.origin == found.origin;) {}
	if (how == RELEASE) return munmap(start, end - start), 1;
	if (!is_one(start, end, &found)) return failed(BAD_ADDRESS), 0;
	mprotect(start, end - start, PROT_READ | PROT_WRITE); // the program finds zeros when it asks for them again
	simulated_memset(start, 0, end - start);
	return mprotect(start, end - start, ONLY_ADDRESSES), 1;
}
FUNCTION(int, VirtualProtect)(void *at, size_t size, uint32_t access, uint32_t *before) {
	struct memory found;
	uint32_t view_access;
	int bits = bits_of(access);
	char *start = PAGE_OF(at), *end = END_OF_PAGES((char *)at + size);
	if (bits < 0) return failed(BAD_PARAMETER), 0;
	if (!before) return failed(NO_POINTER), 0;
	if (gander_view_with(at, &view_access) && bits & ~bits_of(view_access)) return gander_unknown(), 0; // the manual does not say the error
	if (!is_committed(start, end) || !gander_memory_at(start, &found) || mprotect(start, end - start, bits)) return failed(BAD_ADDRESS), 0;
	return *before = access_of(found.bits), 1;
}

struct region { void *start, *origin; uint32_t first_access; uint16_t part; size_t size; uint32_t state, access, type; };
FUNCTION(size_t, VirtualQuery)(const void *at, struct region *to, size_t size) {
	enum { OF_IMAGE = 0x1000000, OF_MAPPING = 0x40000, OF_PROGRAM = 0x20000 };
	struct memory found;
	uint32_t view_access;
	if (size < sizeof *to) return failed(BAD_LENGTH), 0;
	if ((uintptr_t)at >= END) return failed(BAD_PARAMETER), 0;
	char *start = PAGE_OF(at), *image = gander_image_with(at), *view = gander_view_with(at, &view_access);
	int is_there = gander_memory_at(at, &found);
	*to = (struct region){.start = start, .size = END_OF_PAGES(found.end) - start, .state = FREE, .access = NO_ACCESS};
	if (is_there) {
		to->origin = image ? image : view ? view : found.origin;
		to->first_access = image ? COPY_OF_ALL : view ? view_access : access_of(found.first_bits);
		to->state = found.bits == ONLY_ADDRESSES ? RESERVE : COMMIT;
		to->access = found.bits == ONLY_ADDRESSES ? 0 : access_of(found.bits);
		to->type = image ? OF_IMAGE : view ? OF_MAPPING : OF_PROGRAM;
	}
	return sizeof *to;
}
FUNCTION(int, FlushInstructionCache)(void *process, const void *at, size_t size) { return 1; }
