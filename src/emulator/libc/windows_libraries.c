/*
 * The libraries, and the functions that a program for Windows looks for by their names. They are made from what the manuals of Microsoft say.
 */
#include "windows.h"
#include <stdio.h>
#include <strings.h>

/* Ours, and the ones that the user gives a result for. */
struct { struct { void *at; const char *name; } *all; size_t count; } gander_functions;
/* What nobody has. The program stops when it calls one, and gander finds its name here. */
enum { MOST_ASKED = 1024, ASKED_SPACING = 16 };
#define ASKED ((char *)0x7f4000000000)
struct { const char *name, *library; } gander_asked[MOST_ASKED];

/* Where a table of the image is, and its size. */
static uint32_t *directory(char *image, int number) { return (uint32_t *)(image + *(uint32_t *)(image + 60) + 136 + number * 8); }
static uint32_t image_size(char *image) { return *(uint32_t *)(image + *(uint32_t *)(image + 60) + 80); }
char *gander_image_with(const void *at) {
	for (size_t i = 0; i < gander_files.count; i++) {
		struct file *file = &gander_files.all[i];
		if (file->state == IS_HERE && (char *)at >= file->start && (char *)at < file->start + image_size(file->start)) return file->start;
	}
	return 0;
}
struct file *gander_file_at(const void *start) {
	for (size_t i = 0; i < gander_files.count; i++) if (gander_files.all[i].start == start) return &gander_files.all[i];
	return 0;
}
/* Windows does not look at the case, and adds `.dll` to a name without a point. The names of the sets of functions lead to kernel32.dll and others. */
static struct file *file_named(const char *path) {
	char name[LONGEST_NAME + 5];
	for (const char *at = path; *at; at++) if (*at == '\\' || *at == '/') path = at + 1;
	size_t size = strnlen(path, LONGEST_NAME);
	memcpy(name, path, size);
	strcpy(name + size, memchr(name, '.', size) ? "" : ".dll");
	const char *wanted = strncasecmp(name, "api-ms-win-", 11) ? name : strncasecmp(name, "api-ms-win-crt-", 15) ? "kernel32.dll" : "ucrtbase.dll";
	for (size_t i = 0; i < gander_files.count; i++) if (!strcasecmp(gander_files.all[i].name, wanted)) return &gander_files.all[i];
	return 0;
}
/* Each letter that is not of ASCII is one that no known name has. */
static const char *narrow(const wide *text, char *to) {
	int i = 0;
	for (; text[i] && i < LONGEST_NAME; i++) to[i] = text[i] < 0x80 ? text[i] : '?';
	return to[i] = 0, to;
}

static void *loaded(const char *name) {
	struct file *file = name ? file_named(name) : gander_files.all;
	return file && file->state != CAN_LOAD ? file->start : failed(NO_MODULE);
}
static void *load(const char *name) {
	struct file *file = file_named(name);
	if (!file) return gander_unknown();
	if (file->state == CAN_LOAD) file->state = IS_LOADED;
	return file->start;
}
static int tell_module(uint32_t flags, const void *address, const char *name, void **to) {
	enum { FROM_ADDRESS = 4 };
	return (*to = flags & FROM_ADDRESS ? gander_image_with(address) : loaded(name)) || (failed(NO_MODULE), 0);
}
FUNCTION(void *, GetModuleHandleA)(const char *name) { return loaded(name); }
FUNCTION(void *, GetModuleHandleW)(const wide *name) { char text[LONGEST_NAME + 1]; return loaded(name ? narrow(name, text) : 0); }
FUNCTION(int, GetModuleHandleExA)(uint32_t flags, const char *name, void **to) { return tell_module(flags, name, name, to); }
FUNCTION(int, GetModuleHandleExW)(uint32_t flags, const wide *name, void **to) {
	char text[LONGEST_NAME + 1];
	return tell_module(flags, name, name && !(flags & 4) ? narrow(name, text) : 0, to);
}
FUNCTION(void *, LoadLibraryA)(const char *name) { return load(name); }
FUNCTION(void *, LoadLibraryW)(const wide *name) { char text[LONGEST_NAME + 1]; return load(narrow(name, text)); }
FUNCTION(void *, LoadLibraryExA)(const char *name, void *file, uint32_t flags) { return load(name); }
FUNCTION(void *, LoadLibraryExW)(const wide *name, void *file, uint32_t flags) { return windows_LoadLibraryW(name); }
FUNCTION(int, FreeLibrary)(void *library) { return 1; }
FUNCTION(void *, RtlPcToFileHeader)(void *at, void **to) { return *to = gander_image_with(at); }

static void *function_named(const char *name, const char *library) {
	for (size_t i = 0; i < gander_functions.count; i++) if (!strcmp(gander_functions.all[i].name, name)) return gander_functions.all[i].at;
	if (!strncmp(name, "wine_", 5)) return failed(NO_FUNCTION); // programs ask for them to know if the system is not Windows
	for (int i = 0; i < MOST_ASKED; i++) {
		if (!gander_asked[i].name) gander_asked[i].name = strdup(name), gander_asked[i].library = library;
		if (!strcmp(gander_asked[i].name, name) && gander_asked[i].library == library) return ASKED + i * ASKED_SPACING;
	}
	return gander_unknown();
}
/* `number`: when there is no name. An export can lead to one of another library, as `other.name`. */
static void *exported(char *image, const char *name, uint32_t number) {
	uint32_t *place = directory(image, 0), *table = (uint32_t *)(image + place[0]), found = -1;
	if (!place[1]) return failed(NO_FUNCTION);
	uint32_t *functions = (uint32_t *)(image + table[7]), *names = (uint32_t *)(image + table[8]);
	uint16_t *numbers = (uint16_t *)(image + table[9]);
	if (!name) found = number - table[4];
	else for (uint32_t i = 0; i < table[6]; i++) if (!strcmp(image + names[i], name)) found = numbers[i];
	if (found >= table[5] || !functions[found]) return failed(NO_FUNCTION);
	char *at = image + functions[found];
	if (functions[found] - place[0] >= place[1]) return at;
	char library[LONGEST_NAME];
	const char *point = strrchr(at, '.');
	snprintf(library, sizeof library, "%.*s.dll", (int)(point - at), at);
	struct file *file = file_named(library);
	if (!file) return gander_unknown();
	if (file->state != IS_HERE) return function_named(point + 1, file->name);
	return point[1] == '#' ? exported(file->start, 0, atoi(point + 2)) : exported(file->start, point + 1, 0);
}
FUNCTION(void *, GetProcAddress)(void *library, const char *name) {
	struct file *file = gander_file_at(library ? library : gander_files.all->start);
	uint32_t number = (uintptr_t)name >> 16 ? 0 : (uintptr_t)name;
	if (!file) return failed(NO_MODULE);
	if (file->state == IS_HERE) return exported(file->start, number ? 0 : name, number);
	return number ? gander_unknown() : function_named(name, file->name);
}
