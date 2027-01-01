/*
 * What changes in musl so that its functions run in the emulator, and the names that programs for glibc use.
 * build.sh compiles it with the internal headers of musl.
 */
#define _GNU_SOURCE
#include <unistd.h>
#include "libc.h"
#include "pthread_impl.h"
#include "stdio_impl.h"
#include <elf.h>
#include <fcntl.h>
#include <link.h>
#include <poll.h>
#include <stdarg.h>
#include <sys/select.h>
#include <string.h>
#include <syslog.h>
#include <wchar.h>

/* Nothing starts this libc, so what its start would write is here. */
static size_t told[] = {AT_PAGESZ, 4096, AT_NULL, 0};
struct __libc __libc = {.page_size = 4096, .auxv = told};
size_t __hwcap;
char *__progname = "program", *__progname_full = "program";
weak_alias(__progname, program_invocation_short_name);
weak_alias(__progname_full, program_invocation_name);

/* gander copies it to where `fs` points, and writes the address there. Its stack is the one of src/engine/emulation/layout.ts, from the end. */
const struct pthread gander_thread = {.tid = 1, .detach_state = DT_JOINABLE, .locale = &__libc.global_locale, .stack = (void *)0x7fff00800000, .stack_size = 0x800000};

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

/* Without a buffer, so the text is out when the function stops. printf needs an address there. */
static unsigned char no_buffer[UNGET];
hidden FILE __stdout_FILE = {.buf = no_buffer + UNGET, .fd = 1, .flags = F_PERM | F_NORD, .lbf = -1, .write = __stdio_write, .seek = __stdio_seek, .close = __stdio_close, .lock = -1};
#undef stdout
FILE *const stdout = &__stdout_FILE;
FILE *volatile __stdout_used = &__stdout_FILE;

/* musl uses its own malloc at some places. gander does all of them. */
hidden void *__libc_malloc(size_t size) { return malloc(size); }
hidden void *__libc_calloc(size_t count, size_t size) { return calloc(count, size); }
hidden void *__libc_realloc(void *old, size_t size) { return realloc(old, size); }
hidden void __libc_free(void *at) { free(at); }

/* `name` is `real`. */
#define SAME(name, real) __asm__(".globl " #name "\n.type " #name ",@function\n" #name ": jmp " #real "@PLT\n");

SAME(fopen64, fopen) SAME(freopen64, freopen) SAME(tmpfile64, tmpfile) SAME(fseeko64, fseeko) SAME(ftello64, ftello) SAME(fgetpos64, fgetpos) SAME(fsetpos64, fsetpos)
SAME(open64, open) SAME(openat64, openat) SAME(creat64, creat) SAME(fcntl64, fcntl) SAME(lseek64, lseek) SAME(pread64, pread) SAME(pwrite64, pwrite) SAME(sendfile64, sendfile)
SAME(stat64, stat) SAME(lstat64, lstat) SAME(fstat64, fstat) SAME(fstatat64, fstatat) SAME(statfs64, statfs) SAME(fstatfs64, fstatfs) SAME(statvfs64, statvfs) SAME(fstatvfs64, fstatvfs)
SAME(__xstat64, __xstat) SAME(__lxstat64, __lxstat) SAME(__fxstat64, __fxstat) SAME(__fxstatat64, __fxstatat)
SAME(truncate64, truncate) SAME(ftruncate64, ftruncate) SAME(mmap64, mmap) SAME(lockf64, lockf) SAME(posix_fadvise64, posix_fadvise) SAME(posix_fallocate64, posix_fallocate)
SAME(readdir64, readdir) SAME(readdir64_r, readdir_r) SAME(scandir64, scandir) SAME(alphasort64, alphasort) SAME(versionsort64, versionsort) SAME(glob64, glob) SAME(globfree64, globfree)
SAME(ftw64, ftw) SAME(nftw64, nftw) SAME(mkstemp64, mkstemp) SAME(mkostemp64, mkostemp) SAME(getrlimit64, getrlimit) SAME(setrlimit64, setrlimit) SAME(prlimit64, prlimit)

SAME(__isoc23_strtol, strtol) SAME(__isoc23_strtoul, strtoul) SAME(__isoc23_strtoll, strtoll) SAME(__isoc23_strtoull, strtoull)
SAME(__isoc23_strtoimax, strtoimax) SAME(__isoc23_strtoumax, strtoumax) SAME(__isoc23_wcstol, wcstol) SAME(__isoc23_wcstoul, wcstoul) SAME(__isoc23_wcstoll, wcstoll) SAME(__isoc23_wcstoull, wcstoull)
SAME(__isoc23_swscanf, swscanf) SAME(__isoc23_vswscanf, vswscanf) SAME(__isoc23_fwscanf, fwscanf) SAME(__isoc23_scanf, scanf) SAME(__isoc23_sscanf, sscanf) SAME(__isoc23_fscanf, fscanf) SAME(__isoc23_vscanf, vscanf) SAME(__isoc23_vsscanf, vsscanf) SAME(__isoc23_vfscanf, vfscanf)

SAME(__strcasecmp, strcasecmp) SAME(__strtok_r, strtok_r) SAME(__mbrlen, mbrlen) SAME(__poll, poll) SAME(__sysconf, sysconf) SAME(__getpagesize, getpagesize) SAME(__dcgettext, dcgettext)
SAME(__strdup, strdup) SAME(__strndup, strndup) SAME(__mempcpy, mempcpy) SAME(__rawmemchr, rawmemchr) SAME(__longjmp_chk, longjmp)

/* There is only one thread, and nobody adds more. */
const char __libc_single_threaded = 1;
int __register_atfork(void) { return 0; }
int __cxa_thread_atexit_impl(void) { return 0; }

void *rawmemchr(const void *at, int byte) { return memchr(at, byte, (size_t)-1 / 2); }
void *reallocarray(void *old, size_t count, size_t size) {
	size_t all;
	if (!__builtin_mul_overflow(count, size, &all)) return realloc(old, all);
	errno = ENOMEM;
	return 0;
}
char *canonicalize_file_name(const char *path) { return realpath(path, 0); }

/*
 * The ones that check the size of the memory. gander stops the program at `__chk_fail`, which says that it is too small.
 */
_Noreturn void __chk_fail(void);
static void check(size_t needed, size_t size) { if (needed > size) __chk_fail(); }

void *__memcpy_chk(void *to, const void *from, size_t count, size_t size) { check(count, size); return memcpy(to, from, count); }
void *__memmove_chk(void *to, const void *from, size_t count, size_t size) { check(count, size); return memmove(to, from, count); }
void *__mempcpy_chk(void *to, const void *from, size_t count, size_t size) { check(count, size); return mempcpy(to, from, count); }
void *__memset_chk(void *to, int byte, size_t count, size_t size) { check(count, size); return memset(to, byte, count); }
void __explicit_bzero_chk(void *to, size_t count, size_t size) { check(count, size); explicit_bzero(to, count); }
char *__strcpy_chk(char *to, const char *from, size_t size) { check(strlen(from) + 1, size); return strcpy(to, from); }
char *__stpcpy_chk(char *to, const char *from, size_t size) { check(strlen(from) + 1, size); return stpcpy(to, from); }
char *__strncpy_chk(char *to, const char *from, size_t count, size_t size) { check(count, size); return strncpy(to, from, count); }
char *__stpncpy_chk(char *to, const char *from, size_t count, size_t size) { check(count, size); return stpncpy(to, from, count); }
char *__strcat_chk(char *to, const char *from, size_t size) { check(strlen(to) + strlen(from) + 1, size); return strcat(to, from); }
char *__strncat_chk(char *to, const char *from, size_t count, size_t size) { check(strlen(to) + strnlen(from, count) + 1, size); return strncat(to, from, count); }
size_t __strlcpy_chk(char *to, const char *from, size_t count, size_t size) { check(count, size); return strlcpy(to, from, count); }
size_t __strlcat_chk(char *to, const char *from, size_t count, size_t size) { check(count, size); return strlcat(to, from, count); }
wchar_t *__wmemcpy_chk(wchar_t *to, const wchar_t *from, size_t count, size_t size) { check(count, size); return wmemcpy(to, from, count); }
wchar_t *__wcscpy_chk(wchar_t *to, const wchar_t *from, size_t size) { check(wcslen(from) + 1, size); return wcscpy(to, from); }

ssize_t __read_chk(int file, void *to, size_t count, size_t size) { check(count, size); return read(file, to, count); }
ssize_t __pread_chk(int file, void *to, size_t count, off_t at, size_t size) { check(count, size); return pread(file, to, count, at); }
ssize_t __pread64_chk(int file, void *to, size_t count, off_t at, size_t size) { return __pread_chk(file, to, count, at, size); }
ssize_t __readlink_chk(const char *path, char *to, size_t count, size_t size) { check(count, size); return readlink(path, to, count); }
ssize_t __readlinkat_chk(int folder, const char *path, char *to, size_t count, size_t size) { check(count, size); return readlinkat(folder, path, to, count); }
size_t __fread_chk(void *to, size_t size, size_t unit, size_t count, FILE *file) { check(count, unit ? size / unit : count); return fread(to, unit, count, file); }
SAME(__fread_unlocked_chk, __fread_chk)
char *__fgets_chk(char *to, size_t size, int count, FILE *file) { check(count, size); return fgets(to, count, file); }
SAME(__fgets_unlocked_chk, __fgets_chk)
char *__getcwd_chk(char *to, size_t count, size_t size) { check(count, size); return getcwd(to, count); }
int __gethostname_chk(char *to, size_t count, size_t size) { check(count, size); return gethostname(to, count); }
char *__realpath_chk(const char *path, char *to, size_t size) { check(PATH_MAX, size); return realpath(path, to); }
int __poll_chk(struct pollfd *files, nfds_t count, int wait, size_t size) { check(count, size / sizeof *files); return poll(files, count, wait); }
long __fdelt_chk(long file) { check(file < 0 ? FD_SETSIZE : file, FD_SETSIZE - 1); return file / (8 * sizeof(long)); }
int __open_2(const char *path, int flags) { return open(path, flags); }
SAME(__open64_2, __open_2)
int __openat_2(int folder, const char *path, int flags) { return openat(folder, path, flags); }
SAME(__openat64_2, __openat_2)

/* `flag`: only that `%n` is not for memory that can change. */
int __vfprintf_chk(FILE *file, int flag, const char *format, va_list values) { return vfprintf(file, format, values); }
int __vprintf_chk(int flag, const char *format, va_list values) { return vprintf(format, values); }
int __vdprintf_chk(int file, int flag, const char *format, va_list values) { return vdprintf(file, format, values); }
int __vasprintf_chk(char **to, int flag, const char *format, va_list values) { return vasprintf(to, format, values); }
int __vsnprintf_chk(char *to, size_t count, int flag, size_t size, const char *format, va_list values) { check(count, size); return vsnprintf(to, count, format, values); }
int __vsprintf_chk(char *to, int flag, size_t size, const char *format, va_list values) {
	int count = vsnprintf(to, size > INT_MAX ? INT_MAX : size, format, values);
	if (count >= 0) check((size_t)count + 1, size);
	return count;
}
void __vsyslog_chk(int priority, int flag, const char *format, va_list values) { vsyslog(priority, format, values); }

/* The same with `...`: it calls `call`, which has the values in `values`. */
#define WITH_VALUES(name, parameters, call) int name parameters { va_list values; va_start(values, format); int written = call; va_end(values); return written; }
WITH_VALUES(__fprintf_chk, (FILE *file, int flag, const char *format, ...), vfprintf(file, format, values))
WITH_VALUES(__printf_chk, (int flag, const char *format, ...), vprintf(format, values))
WITH_VALUES(__dprintf_chk, (int file, int flag, const char *format, ...), vdprintf(file, format, values))
WITH_VALUES(__asprintf_chk, (char **to, int flag, const char *format, ...), vasprintf(to, format, values))
WITH_VALUES(__snprintf_chk, (char *to, size_t count, int flag, size_t size, const char *format, ...), __vsnprintf_chk(to, count, flag, size, format, values))
WITH_VALUES(__sprintf_chk, (char *to, int flag, size_t size, const char *format, ...), __vsprintf_chk(to, flag, size, format, values))
WITH_VALUES(__syslog_chk, (int priority, int flag, const char *format, ...), (vsyslog(priority, format, values), 0))

/* musl does not have these two. */
unsigned error_message_count;
static void report(int status, int code, const char *file, unsigned line, const char *format, va_list values) {
	fprintf(stderr, file ? "%s:%s:%u: " : "%s: ", __progname_full, file, line);
	vfprintf(stderr, format, values);
	if (code) fprintf(stderr, ": %s", strerror(code));
	fputc('\n', stderr);
	error_message_count++;
	if (status) exit(status);
}
void error(int status, int code, const char *format, ...) { va_list values; va_start(values, format); report(status, code, 0, 0, format, values); va_end(values); }
void error_at_line(int status, int code, const char *file, unsigned line, const char *format, ...) { va_list values; va_start(values, format); report(status, code, file, line, format, values); va_end(values); }

/* The compiler uses them to multiply complex numbers. The real ones also correct results with infinities. */
#define MULTIPLY(name, type) _Complex type name(type a, type b, type c, type d) { return __builtin_complex(a * c - b * d, a * d + b * c); }
MULTIPLY(__mulsc3, float)
MULTIPLY(__muldc3, double)
MULTIPLY(__mulxc3, long double)
