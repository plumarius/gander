/*
 * What a program for Linux asks about the files in its memory. The one for Windows is windows_libraries.c.
 */
#define _GNU_SOURCE
#include <elf.h>
#include <link.h>

/* The files in the memory, which gander writes. The code that looks for the `catch` of an exception asks for them. */
struct file { size_t moved; const Elf64_Ehdr *start; const char *name; };
struct { const struct file *at; size_t count; } gander_files;

int dl_iterate_phdr(int (*call)(struct dl_phdr_info *, size_t, void *), void *data) {
	int result = 0;
	for (size_t i = 0; i < gander_files.count && !result; i++) {
		const struct file *file = &gander_files.at[i];
		struct dl_phdr_info info = {
			.dlpi_addr = file->moved, .dlpi_name = file->name, .dlpi_phdr = (const void *)((const char *)file->start + file->start->e_phoff),
			.dlpi_phnum = file->start->e_phnum, .dlpi_adds = gander_files.count,
		};
		result = call(&info, sizeof info, data);
	}
	return result;
}

/* The one of glibc 2.35 and later, for one address. */
struct found { unsigned long long flags; void *start, *end, *link_map, *unwind_table; unsigned long long reserved[7]; };
int _dl_find_object(void *at, struct found *found) {
	for (size_t i = 0; i < gander_files.count; i++) {
		const struct file *file = &gander_files.at[i];
		const Elf64_Phdr *segments = (const void *)((const char *)file->start + file->start->e_phoff);
		size_t start = -1, end = 0, table = 0;
		int has = 0;
		for (int j = 0; j < file->start->e_phnum; j++) {
			size_t from = file->moved + segments[j].p_vaddr, to = from + segments[j].p_memsz;
			if (segments[j].p_type == PT_GNU_EH_FRAME) table = from;
			if (segments[j].p_type != PT_LOAD) continue;
			if (from < start) start = from;
			if (to > end) end = to;
			has |= (size_t)at >= from && (size_t)at < to;
		}
		if (!has) continue;
		*found = (struct found){.start = (void *)start, .end = (void *)end, .unwind_table = (void *)table};
		return 0;
	}
	return -1;
}
