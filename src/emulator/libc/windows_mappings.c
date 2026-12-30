/*
 * Files as memory, and memory that has a handle. They are made from what the manuals of Microsoft say.
 */
#include "windows_files.h"
#include <sys/mman.h>

enum { PAGE = 0x1000, READ_ONLY = 2, READ_WRITE = 4, WRITE_COPY = 8 };
/* It lives while it has a handle or a view. */
struct mapping {
	int users;
	uint32_t protection;
	uint64_t size;
	/* 0: only memory, which is in `memory`, and nobody can use it without a view. */
	uint64_t file;
	int number;
	char *memory;
};
static struct mapping mappings[64];
/* `access`: what the program can do with it, in the numbers of a mapping. */
static struct view { char *start; size_t size; struct mapping *of; uint32_t access; } views[64];
#define EACH(type, each, all) for (struct type *each = all; each < all + 64; each++)

void gander_share(struct mapping *mapping) { mapping->users++; }
void gander_release(struct mapping *mapping) {
	if (--mapping->users) return;
	if (mapping->file) __syscall(SYS_close, mapping->number);
	else munmap(mapping->memory, mapping->size);
}
/* The view would show what changes in the file, and a file with a mapping cannot get smaller. */
int gander_is_mapped(uint64_t file) {
	EACH(mapping, each, mappings) if (each->users && each->file && (!file || each->file == file)) return 1;
	return 0;
}
static struct view *view_with(const void *at) {
	EACH(view, each, views) if ((char *)at >= each->start && (char *)at < each->start + each->size) return each;
	return 0;
}
char *gander_view_with(const void *at, uint32_t *access) {
	struct view *view = view_with(at);
	if (!view) return 0;
	if (view->access == WRITE_COPY) gander_unknown(); // each page says if the program wrote to it
	return *access = view->access, view->start;
}

/* What the file has to be for the mapping. 0: the program has the error. */
static int prepare(struct mapping *to, struct handle *file) {
	struct stat about;
	if (!file) return 0;
	if (!(file->access & READS) || to->protection == READ_WRITE && !(file->access & WRITES)) return failed(DENIED), 0;
	__syscall(SYS_fstat, file->number, &about);
	if (!to->size && !about.st_size) return failed(IS_EMPTY), 0;
	if (!to->size) to->size = about.st_size;
	if (to->size > about.st_size) {
		if (to->protection != READ_WRITE) return gander_unknown(), 0;
		gander_will_use(file, 1);
		if (gander_told(__syscall(SYS_ftruncate, file->number, to->size)) < 0) return 0;
	}
	to->file = file->file;
	return (to->number = __syscall(SYS_dup, file->number)) >= 0 || (gander_unknown(), 0); // Windows has room for more
}
FUNCTION(void *, CreateFileMappingW)(void *handle, void *security, uint32_t protection, uint32_t high, uint32_t low, const void *name) {
	enum { AT_ONCE = 0x8000000 };
	struct mapping made = {1, protection & ~AT_ONCE, (uint64_t)high << 32 | low}, *to = mappings;
	while (to < mappings + 64 && to->users) to++;
	if (name || made.protection != READ_ONLY && made.protection != READ_WRITE && made.protection != WRITE_COPY || to == mappings + 64) return gander_unknown();
	if (handle == NO_HANDLE) {
		if (!made.size) return failed(BAD_PARAMETER);
		made.memory = mmap(0, made.size, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
		if (made.memory == MAP_FAILED) return failed(NO_PLACE);
	} else if (!prepare(&made, gander_handle(handle, ON_DISK))) return 0;
	*to = made;
	LAST_ERROR = 0; // it was not there before
	return gander_add_handle((struct handle){MAPPING, .mapping = to});
}
ALSO(CreateFileMappingA, CreateFileMappingW)

/* gander does not write to a file what the program writes to its memory, so it stops for such a view. */
FUNCTION(void *, MapViewOfFileEx)(void *handle, uint32_t access, uint32_t high, uint32_t low, size_t size, void *at) {
	enum { COPIES = 1, WRITES_TO_ALL = 2, ONLY_READS = 4, ALL = 0xf001f, UNIT = 0x10000 };
	struct handle *found = gander_handle(handle, MAPPING);
	if (!found) return 0;
	struct mapping *mapping = found->mapping;
	uint64_t from = (uint64_t)high << 32 | low;
	int writes = access == ALL || access == WRITES_TO_ALL || access == (WRITES_TO_ALL | ONLY_READS), copies = access == COPIES;
	if (at || !writes && !copies && access != ONLY_READS) return gander_unknown();
	if (writes && mapping->protection != READ_WRITE) return failed(DENIED);
	if (from % UNIT) return failed(NOT_ALIGNED);
	if (from >= mapping->size || size > mapping->size - from || (mapping->file ? writes : copies)) return gander_unknown();
	if (!size) size = mapping->size - from;
	struct view *view = views;
	EACH(view, each, views) {
		if (each->size && each->of == mapping && !mapping->file) return gander_unknown(); // the second one would have another address
		if (!each->size) view = each;
	}
	if (view->size) return gander_unknown();
	char *start = mapping->memory + from;
	if (mapping->file) start = mmap(0, size, copies ? PROT_READ | PROT_WRITE : PROT_READ, MAP_PRIVATE, mapping->number, from);
	else mprotect(start, size, writes ? PROT_READ | PROT_WRITE : PROT_READ);
	if (start == MAP_FAILED) return failed(NO_PLACE);
	gander_share(mapping);
	*view = (struct view){start, size, mapping, copies ? WRITE_COPY : writes ? READ_WRITE : READ_ONLY};
	return start;
}
FUNCTION(void *, MapViewOfFile)(void *handle, uint32_t access, uint32_t high, uint32_t low, size_t size) { return windows_MapViewOfFileEx(handle, access, high, low, size, 0); }
FUNCTION(int, UnmapViewOfFile)(const void *at) {
	struct view *view = view_with(at);
	if (!view) return failed(BAD_ADDRESS), 0;
	if (view->start != at) return gander_unknown(), 0;
	if (view->of->file) munmap(view->start, view->size);
	else mprotect(view->start, view->size, PROT_NONE);
	gander_release(view->of);
	return view->size = 0, 1;
}
FUNCTION(int, FlushViewOfFile)(const void *at, size_t size) { return view_with(at) ? 1 : (failed(BAD_ADDRESS), 0); }
