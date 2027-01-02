/*
 * The files in the memory of a program for Linux, and what it asks about them while it runs: names (`dlsym`), files (`dlopen`) and addresses (`dladdr`).
 * They are made from the manuals and the ELF specification, and from what programs print. Those of a program for Windows are in windows_libraries.c.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <elf.h>
#include <link.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* `moved`: how far it is from its own addresses. `thread`: where its variables of the thread are. gander writes the list, and a program gets a place in it as the handle of a file. */
struct file { size_t moved; const Elf64_Ehdr *start; char *thread; const char *name; };
struct { const struct file *at; size_t count; } gander_files;
/* The handle of our libc, which is not in the list. */
extern const Elf64_Ehdr __ehdr_start __attribute__((visibility("hidden")));
static const struct file own = {.name = "/lib/libc.so.6", .start = &__ehdr_start};
/* What our libc has, with the addresses that the program knows. */
struct { const struct { void *at; const char *name; } *all; size_t count; } gander_functions;
/* What the user said that `dlopen` gives for a file that is not here. */
struct { size_t is_given; void *result; } gander_opened;
/* Stops the program at its call to the function of here that uses this. gander finds that function by the address that this one returns to, so the call cannot become a jump. */
extern void *gander_unknown(void) __attribute__((not_tail_called));
void gander_note(const char *text);

void *gander_function_named(const char *name) {
	for (size_t i = 0; i < gander_functions.count; i++) if (!strcmp(gander_functions.all[i].name, name)) return gander_functions.all[i].at;
	return 0;
}

static const Elf64_Phdr *segments_of(const struct file *file) { return (const void *)((const char *)file->start + file->start->e_phoff); }
/* 0: no file has the address. */
static const struct file *file_with(const void *at) {
	for (const struct file *file = gander_files.at; file < gander_files.at + gander_files.count; file++) {
		const Elf64_Phdr *segments = segments_of(file);
		for (int i = 0; i < file->start->e_phnum; i++) if (segments[i].p_type == PT_LOAD && (size_t)at - file->moved - segments[i].p_vaddr < segments[i].p_memsz) return file;
	}
	return 0;
}

/* The code that looks for the `catch` of an exception uses these two. */
int dl_iterate_phdr(int (*call)(struct dl_phdr_info *, size_t, void *), void *data) {
	int result = 0;
	for (size_t i = 0; i < gander_files.count && !result; i++) {
		const struct file *file = &gander_files.at[i];
		struct dl_phdr_info info = {
			.dlpi_addr = file->moved, .dlpi_name = file->name, .dlpi_phdr = segments_of(file), .dlpi_phnum = file->start->e_phnum, .dlpi_adds = gander_files.count,
		};
		result = call(&info, sizeof info, data);
	}
	return result;
}
/* The one of glibc 2.35 and later, for one address. */
struct found { unsigned long long flags; void *start, *end, *link_map, *unwind_table; unsigned long long reserved[7]; };
int _dl_find_object(void *at, struct found *found) {
	const struct file *file = file_with(at);
	if (!file) return -1;
	const Elf64_Phdr *segments = segments_of(file);
	size_t start = -1, end = 0, table = 0;
	for (int i = 0; i < file->start->e_phnum; i++) {
		size_t from = file->moved + segments[i].p_vaddr, to = from + segments[i].p_memsz;
		if (segments[i].p_type == PT_GNU_EH_FRAME) table = from;
		if (segments[i].p_type != PT_LOAD) continue;
		if (from < start) start = from;
		if (to > end) end = to;
	}
	*found = (struct found){.start = (void *)start, .end = (void *)end, .unwind_table = (void *)table};
	return 0;
}

/* What the dynamic section of a file says about its symbols. `gnu` and `older` are the two tables that find a name by its hash, and a file can have only one of them. */
struct symbols { const Elf64_Dyn *section; const Elf64_Sym *all; const char *names; const uint16_t *versions; const Elf64_Verdef *defined; const uint32_t *gnu, *older; };
static struct symbols symbols_of(const struct file *file) {
	struct symbols found = {0};
	const Elf64_Phdr *segments = segments_of(file);
	for (int i = 0; i < file->start->e_phnum; i++) if (segments[i].p_type == PT_DYNAMIC) found.section = (const void *)(file->moved + segments[i].p_vaddr);
	for (const Elf64_Dyn *entry = found.section; entry && entry->d_tag != DT_NULL; entry++) {
		const void *at = (const void *)(file->moved + entry->d_un.d_ptr);
		switch (entry->d_tag) {
		case DT_SYMTAB: found.all = at; break;
		case DT_STRTAB: found.names = at; break;
		case DT_VERSYM: found.versions = at; break;
		case DT_VERDEF: found.defined = at; break;
		case DT_GNU_HASH: found.gnu = at; break;
		case DT_HASH: found.older = at; break;
		}
	}
	return found;
}
/* Both tables have lists of symbols, and a hash says which list has a name. 0 ends a list. The table of GNU starts with how many lists there are, the first symbol that it has, and the size of a filter. */
static uint32_t lists_of(const struct symbols *in) { return in->gnu ? in->gnu[0] : in->older ? in->older[0] : 0; }
static uint32_t first_in(const struct symbols *in, uint32_t list) { return in->gnu ? in->gnu[4 + in->gnu[2] * 2 + list] : in->older[2 + list]; }
static uint32_t next_of(const struct symbols *in, uint32_t i) {
	if (!in->gnu) return in->older[2 + in->older[0] + i];
	return in->gnu[4 + in->gnu[2] * 2 + in->gnu[0] + i - in->gnu[1]] & 1 ? 0 : i + 1;
}

/* `wanted`: 0 for `dlsym`, which never gives what a library only keeps for old programs. */
static int has_version(const struct symbols *in, uint32_t i, const char *wanted) {
	enum { OLD = 0x8000 };
	if (!in->versions) return 1;
	if (!wanted) return !(in->versions[i] & OLD);
	int number = in->versions[i] & ~OLD;
	for (const Elf64_Verdef *each = in->defined; each; each = each->vd_next ? (const void *)((const char *)each + each->vd_next) : 0) {
		const Elf64_Verdaux *name = (const void *)((const char *)each + each->vd_aux);
		if (each->vd_ndx == number) return !(each->vd_flags & VER_FLG_BASE) && !strcmp(in->names + name->vda_name, wanted);
	}
	return number > VER_NDX_GLOBAL; // a copy of something of another library, which says the version
}
static void *in_file(const struct file *file, const char *name, const char *version) {
	struct symbols in = symbols_of(file);
	uint32_t gnu = 5381, older = 0;
	for (const unsigned char *at = (const unsigned char *)name; *at; at++) {
		gnu = gnu * 33 + *at;
		older = (older << 4) + *at;
		older = (older ^ (older >> 28 << 4)) & 0xfffffff;
	}
	uint32_t lists = lists_of(&in);
	for (uint32_t i = lists ? first_in(&in, (in.gnu ? gnu : older) % lists) : 0; i; i = next_of(&in, i)) {
		const Elf64_Sym *symbol = &in.all[i];
		int type = ELF64_ST_TYPE(symbol->st_info);
		/* A program at a fixed address gives one to a function of another library, whose symbol has no section. All the files use that one. */
		int is_here = type == STT_TLS ? symbol->st_shndx != SHN_UNDEF : symbol->st_value != 0;
		if (!is_here || ELF64_ST_BIND(symbol->st_info) == STB_LOCAL || strcmp(in.names + symbol->st_name, name) || !has_version(&in, i, version)) continue;
		if (type == STT_TLS) return file->thread + symbol->st_value;
		void *at = (void *)(file->moved + symbol->st_value);
		return type == STT_GNU_IFUNC ? ((void *(*)(void))at)() : at;
	}
	return 0;
}

/* gander has no file for these (see ofSystem.ts): our libc is all of them. */
static const char *const of_system[] = {
	"libc.so.6", "libm.so.6", "libdl.so.2", "libpthread.so.0", "librt.so.1", "libutil.so.1", "libresolv.so.2", "libanl.so.1", "libmvec.so.1", "ld-linux-x86-64.so.2",
	"libc.so", "libc.musl-x86_64.so.1", "ld-musl-x86_64.so.1",
};
static const char *last_part(const char *path) { const char *slash = strrchr(path, '/'); return slash ? slash + 1 : path; }
static const struct file *file_named(const char *path) {
	const char *name = last_part(path);
	for (size_t i = 0; i < gander_files.count; i++) if (!strcmp(last_part(gander_files.at[i].name), name)) return &gander_files.at[i];
	for (size_t i = 0; i < sizeof of_system / sizeof *of_system; i++) if (!strcmp(of_system[i], name)) return &own;
	return 0;
}

static const char *last_error;
static void *fail(const char *format, ...) {
	static char text[300];
	va_list values;
	va_start(values, format);
	vsnprintf(text, sizeof text, format, values);
	va_end(values);
	last_error = text;
	return 0;
}
char *dlerror(void) { const char *error = last_error; last_error = 0; return (char *)error; }

/* A real system can have what gander does not, and then the program goes another way. The first names are enough. */
static void note_missing(const char *name) {
	if (!*name) return;
	static char text[200] = "dlsym gives 0 for names that a real system could have:";
	size_t used = strlen(text), size = strlen(name);
	for (const char *at = text; (at = strstr(at, name)); at++) if (at[-1] == ' ' && (!at[size] || at[size] == ',')) return;
	if (used + size + 3 > sizeof text) return;
	sprintf(text + used, "%s%s", text[used - 1] == ':' ? " " : ", ", name);
	gander_note(text);
}

static void *look_for(void *handle, const char *name, const char *version, const void *caller) {
	const struct file *files[gander_files.count + 1], *program = gander_files.at, *end = program + gander_files.count, *first = program;
	size_t count = 0;
	int is_one = handle != RTLD_DEFAULT && handle != RTLD_NEXT && handle != program, has_libc = !is_one || handle == &own;
	last_error = 0;
	if (handle == RTLD_NEXT) {
		const struct file *from = file_with(caller);
		if (!from) return gander_unknown();
		first = from + 1;
	}
	if (!is_one) for (; first < end; first++) files[count++] = first;
	else if (handle != &own) files[count++] = handle;
	for (size_t i = 0; i < count; i++) {
		void *found = in_file(files[i], name, version);
		if (found) return found;
		if (!is_one) continue;
		/* The libraries that it needs go after the ones that are waiting. */
		struct symbols in = symbols_of(files[i]);
		for (const Elf64_Dyn *entry = in.section; entry->d_tag != DT_NULL; entry++) {
			const struct file *needed = entry->d_tag == DT_NEEDED ? file_named(in.names + entry->d_un.d_val) : 0;
			size_t known = 0;
			while (known < count && files[known] != needed) known++;
			if (needed == &own) has_libc = 1;
			else if (needed && known == count) files[count++] = needed;
		}
	}
	void *found = has_libc ? gander_function_named(name) : 0;
	if (found) return found;
	/* Only a system could have more, and it has nothing of what another file here has. */
	size_t others = 0;
	while (handle != RTLD_NEXT && others < gander_files.count && !in_file(&program[others], name, 0)) others++;
	if (has_libc && (handle == RTLD_NEXT || others == gander_files.count)) note_missing(name);
	const char *where = is_one ? ((const struct file *)handle)->name : program->name;
	return version ? fail("%s: undefined symbol: %s, version %s", where, name, version) : fail("%s: undefined symbol: %s", where, name);
}
void *dlsym(void *restrict handle, const char *restrict name) { return look_for(handle, name, 0, __builtin_return_address(0)); }
void *dlvsym(void *restrict handle, const char *restrict name, const char *restrict version) { return look_for(handle, name, version, __builtin_return_address(0)); }

/* Only finds the files that are here. To load one more, gander would have to put it in the memory and in `gander_files`. */
void *dlopen(const char *path, int flags) {
	static char text[200];
	last_error = 0;
	if (!path || !*path) return (void *)gander_files.at;
	const struct file *file = file_named(path);
	if (file) {
		if (strchr(path, '/') && file != &own && strcmp(path, file->name)) {
			snprintf(text, sizeof text, "dlopen: %s is the library with that name that the program already has. gander does not know if it is the same file", path);
			gander_note(text);
		}
		return (void *)file;
	}
	if (flags & RTLD_NOLOAD) return fail("%s: it is not in the memory", path);
	if (gander_opened.is_given) return gander_opened.result ? gander_opened.result : fail("%s: cannot open it, because there is no such file", path);
	snprintf(text, sizeof text, "dlopen: %s is not in the memory, and gander does not know if there is such a file", path);
	gander_note(text);
	return gander_unknown();
}
int dlclose(void *handle) { return 0; }

int dladdr(const void *at, Dl_info *info) {
	for (size_t i = 0; i < gander_functions.count; i++) {
		if (gander_functions.all[i].at != at) continue;
		*info = (Dl_info){.dli_fname = own.name, .dli_fbase = (void *)own.start, .dli_sname = gander_functions.all[i].name, .dli_saddr = (void *)at};
		return 1;
	}
	const struct file *file = file_with(at);
	if (!file) return 0;
	struct symbols in = symbols_of(file);
	const Elf64_Sym *nearest = 0;
	size_t place = (size_t)at - file->moved;
	for (uint32_t list = 0; list < lists_of(&in); list++) {
		for (uint32_t i = first_in(&in, list); i; i = next_of(&in, i)) {
			const Elf64_Sym *symbol = &in.all[i];
			size_t value = symbol->st_value;
			int has = value && (place == value || (place > value && place - value < symbol->st_size));
			if (has && ELF64_ST_BIND(symbol->st_info) != STB_LOCAL && ELF64_ST_TYPE(symbol->st_info) != STT_TLS && (!nearest || value > nearest->st_value)) nearest = symbol;
		}
	}
	*info = (Dl_info){.dli_fname = file->name, .dli_fbase = (void *)file->start};
	if (nearest) info->dli_sname = in.names + nearest->st_name, info->dli_saddr = (void *)(file->moved + nearest->st_value);
	return 1;
}
