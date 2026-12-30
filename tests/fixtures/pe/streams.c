/* Functions that use files with the C library of Windows. Each one prints what it got. */
typedef unsigned long long word;
typedef unsigned short wide;
typedef struct file FILE;
#define IMPORT __declspec(dllimport)
#define EXPORT __declspec(dllexport)
IMPORT FILE *fopen(const char *path, const char *mode);
IMPORT FILE *_wfopen(const wide *path, const wide *mode);
IMPORT int fopen_s(FILE **to, const char *path, const char *mode);
IMPORT FILE *_fsopen(const char *path, const char *mode, int sharing);
IMPORT FILE *_fdopen(int number, const char *mode);
IMPORT FILE *freopen(const char *path, const char *mode, FILE *file);
IMPORT int fclose(FILE *file);
IMPORT word fread(void *to, word size, word count, FILE *file);
IMPORT word fwrite(const void *from, word size, word count, FILE *file);
IMPORT char *fgets(char *to, int size, FILE *file);
IMPORT int fputs(const char *text, FILE *file);
IMPORT int fgetc(FILE *file);
IMPORT int fputc(int letter, FILE *file);
IMPORT int ungetc(int letter, FILE *file);
IMPORT int fprintf(FILE *file, const char *format, ...);
IMPORT int printf(const char *format, ...);
IMPORT int fflush(FILE *file);
IMPORT int fseek(FILE *file, int distance, int from);
IMPORT int ftell(FILE *file);
IMPORT long long _ftelli64(FILE *file);
IMPORT void rewind(FILE *file);
IMPORT int fgetpos(FILE *file, long long *to);
IMPORT int fsetpos(FILE *file, const long long *at);
IMPORT int feof(FILE *file);
IMPORT int ferror(FILE *file);
IMPORT void clearerr(FILE *file);
IMPORT int setvbuf(FILE *file, char *buffer, int mode, word size);
IMPORT int _fileno(FILE *file);
IMPORT int _open(const char *path, int flags, ...);
IMPORT int _sopen_s(int *to, const char *path, int flags, int sharing, int permissions);
IMPORT int _read(int number, void *to, unsigned size);
IMPORT int _write(int number, const void *from, unsigned size);
IMPORT int _close(int number);
IMPORT int _lseek(int number, int distance, int from);
IMPORT int _tell(int number);
IMPORT int _eof(int number);
IMPORT int _setmode(int number, int mode);
IMPORT int _isatty(int number);
IMPORT int _dup(int number);
IMPORT int _dup2(int number, int to);
IMPORT int _filelength(int number);
IMPORT int _chsize_s(int number, long long size);
IMPORT long long _get_osfhandle(int number);
IMPORT int _open_osfhandle(long long handle, int flags);
IMPORT int _access(const char *path, int mode);
IMPORT int rename(const char *from, const char *to);
IMPORT int remove(const char *path);
IMPORT int _fstat64(int number, void *to);
IMPORT int _fstat64i32(int number, void *to);
IMPORT int _fstat32(int number, void *to);
IMPORT int _fstat32i64(int number, void *to);
IMPORT int _stat64(const char *path, void *to);
IMPORT int _wstat64i32(const wide *path, void *to);
IMPORT int _gmtime64_s(int *to, const long long *from);
IMPORT int *_gmtime64(const long long *from);
IMPORT word wcstombs(char *to, const wide *from, word room);
IMPORT char **localeconv(void);
IMPORT int *_errno(void);
IMPORT void *malloc(word size);
IMPORT void free(void *at);
/* Of msvcrt.dll. */
IMPORT char *__iob_func(void);

enum { FROM_START, FROM_HERE, FROM_END, CREATING = 0x100, EMPTYING = 0x200, ONLY_NEW = 0x400, TEXT = 0x4000, BINARY = 0x8000 };
#define TELL(call) do { *_errno() = 0; int result = (int)(word)(call); int error = *_errno(); printf("%s: %d, errno %d\n", #call, result, error); } while (0)

/* A text, with the ends of its lines and what is not a letter as numbers. */
static void show(const char *bytes, word size) {
	printf("%u bytes: ", (unsigned)size);
	for (word i = 0; i < size; i++) printf(bytes[i] >= ' ' ? "%c" : "<%d>", bytes[i]);
	printf("\n");
}

EXPORT int count_lines(const char *path) {
	char line[16];
	int lines = 0;
	FILE *file = fopen(path, "r");
	if (!file) return -*_errno();
	while (fgets(line, sizeof line, file)) lines++;
	return fclose(file), lines;
}

/* The same file as a text and as bytes. */
EXPORT int read_modes(const wide *path) {
	static const wide *const modes[] = {L"r", L"rb"};
	char bytes[64];
	for (int i = 0; i < 2; i++) {
		FILE *file = _wfopen(path, modes[i]);
		fseek(file, 0, FROM_END);
		printf("size %d. ", ftell(file));
		rewind(file);
		show(bytes, fread(bytes, 1, sizeof bytes, file));
		printf("at the end %d, error %d\n", !!feof(file), !!ferror(file));
		fclose(file);
	}
	return 0;
}
/* Where the program is after each line, and back to the second one. */
EXPORT int tell_lines(const char *path, const char *mode) {
	char line[64];
	long long second;
	FILE *file = fopen(path, mode);
	fgets(line, sizeof line, file);
	printf("%lld ", _ftelli64(file));
	fgetpos(file, &second);
	fgets(line, sizeof line, file);
	printf("%d\n", ftell(file));
	fsetpos(file, &second);
	fgets(line, sizeof line, file);
	printf("again %s", line);
	int letter = fgetc(file);
	ungetc(letter, file);
	fseek(file, 1, FROM_HERE);
	printf("%d is not %d\n", fgetc(file), letter);
	return fclose(file);
}

EXPORT int write_modes(const char *path) {
	FILE *file = fopen(path, "w");
	fprintf(file, "one %d\n", 1);
	fputs("two\r\n", file);
	fputc('\n', file);
	TELL(ftell(file));
	TELL(fgetc(file));
	fclose(file);
	file = fopen(path, "ab+");
	TELL(ftell(file));
	fwrite("a\nb", 1, 3, file);
	TELL(ftell(file));
	rewind(file);
	char bytes[64];
	show(bytes, fread(bytes, 1, sizeof bytes, file));
	return fclose(file);
}
/* A Ctrl-Z at the end goes away before the program adds something. */
EXPORT int add_after_end(const char *path) {
	FILE *file = fopen(path, "a+");
	fputs("more", file);
	return fclose(file);
}

EXPORT int errors(const char *path) {
	FILE *file;
	int number;
	TELL(fopen("none.txt", "r"));
	TELL(fopen(path, "tr"));
	TELL(fopen(path, "wx"));
	TELL(fopen_s(&file, path, "r+"));
	TELL(!!fopen(path, "r")); // fopen_s shares nothing
	TELL(fclose(file));
	TELL(_open(path, 3));
	TELL(_open(path, 1 | CREATING | ONLY_NEW, 0x180));
	TELL(_sopen_s(&number, path, 0, 0x99, 0));
	TELL(_read(77, &number, 1));
	number = _open(path, 0);
	TELL(_write(number, "x", 1));
	TELL(_lseek(number, -1, FROM_START));
	TELL(remove(path));
	TELL(_close(number));
	TELL(_close(number));
	TELL(_access(path, 4));
	TELL(_access("none.txt", 0));
	TELL(rename("none.txt", path));
	TELL(rename(path, path + 1));
	TELL(remove(path + 1));
	TELL(remove(path + 1));
	return 0;
}

EXPORT int descriptors(const char *path) {
	char bytes[32];
	int number = _open(path, 0), copy = _dup(number);
	printf("%d and %d, terminal %d and %d\n", number, copy, !!_isatty(number), !!_isatty(1));
	show(bytes, _read(number, bytes, 3));
	printf("at %d, end %d, size %d\n", _tell(copy), _eof(copy), _filelength(copy));
	printf("it was 0x%x\n", _setmode(copy, BINARY));
	_lseek(copy, 0, FROM_START);
	show(bytes, _read(copy, bytes, sizeof bytes));
	printf("the handle is another number: %d\n", _get_osfhandle(number) != number);
	int again = _open_osfhandle(_get_osfhandle(copy), 0);
	_lseek(again, -1, FROM_END);
	show(bytes, _read(again, bytes, 1));
	_close(number);
	printf("the first free one: %d\n", _dup(again));
	return 0;
}
EXPORT int change_size(const char *path) {
	int number = _open(path, 2 | CREATING | EMPTYING | BINARY, 0x180);
	_write(number, "abcdef", 6);
	TELL(_chsize_s(number, 3));
	TELL(_chsize_s(number, -1));
	TELL(_tell(number));
	TELL(_chsize_s(number, 5));
	return _close(number);
}
/* What the program prints goes to a file, and then to the terminal again. */
EXPORT int redirect(const char *path) {
	int screen = _dup(1), number = _open(path, 1 | CREATING | EMPTYING, 0x180);
	_dup2(number, 1);
	printf("to the file\n");
	fflush((FILE *)(__iob_func() + 48));
	_dup2(screen, 1);
	return printf("to the terminal\n");
}

/* The program computes the address of the output and of the errors, as the headers of the older C library do. */
EXPORT int standard(void) {
	FILE *first = (FILE *)__iob_func();
	char line[32];
	fprintf((FILE *)((char *)first + 48), "output %d\n", _fileno((FILE *)((char *)first + 96)));
	return fgets(line, sizeof line, first) ? printf("input %s", line) : -1;
}

#define INT(at) (*(int *)(about + (at)))
#define LONG(at) (*(long long *)(about + (at)))
#define SHORT(at) (*(unsigned short *)(about + (at)))
/* The places are the ones of `struct _stat64` and the others in the manual. */
EXPORT int describe(const char *path, const wide *same) {
	char about[64];
	int number = _open(path, 0);
	_stat64(path, about);
	printf("drive %d and %d, mode 0x%x, names %d, size %lld, times %lld %lld %lld\n", INT(0), INT(16), SHORT(6), SHORT(8), LONG(24), LONG(32), LONG(40), LONG(48));
	_wstat64i32(same, about);
	printf("size %d, times %lld %lld %lld\n", INT(20), LONG(24), LONG(32), LONG(40));
	_fstat64(number, about);
	printf("mode 0x%x, size %lld, time %lld\n", SHORT(6), LONG(24), LONG(40));
	_fstat64i32(number, about);
	printf("mode 0x%x, size %d, time %lld\n", SHORT(6), INT(20), LONG(32));
	_fstat32(number, about);
	printf("mode 0x%x, size %d, time %d\n", SHORT(6), INT(20), INT(28));
	_fstat32i64(number, about);
	printf("mode 0x%x, size %lld, time %d\n", SHORT(6), LONG(24), INT(36));
	_fstat64(1, about);
	printf("terminal 0x%x, number %d\n", SHORT(6), INT(0));
	TELL(_stat64("none.txt", about));
	return 0;
}

EXPORT int after_close(const char *path) {
	FILE *file = fopen(path, "r");
	fclose(file);
	return fgetc(file);
}
EXPORT int look_inside(const char *path) { return *(int *)((char *)fopen(path, "r") + 8); }
EXPORT int read_twice(const char *path) {
	char bytes[4];
	FILE *file = freopen(path, "rb", (FILE *)__iob_func());
	setvbuf(file, 0, 4, 0);
	show(bytes, fread(bytes, 1, 2, file));
	printf("it only read these: %d\n", _tell(_fileno(file)));
	return fclose(file);
}

/* What libraries use next to a file: the date, and its name in other letters. */
EXPORT int around(const wide *name) {
	char bytes[8] = "-------";
	int parts[9];
	const long long now = 1767225600, never = -1;
	_gmtime64_s(parts, &now);
	printf("%d-%d-%d, day %d\n", parts[5] + 1900, parts[4] + 1, parts[3], _gmtime64(&now)[6]);
	TELL(_gmtime64_s(parts, &never));
	printf("%d %d\n", parts[0], !!_gmtime64(&never));
	printf("point %s, size %llu\n", *localeconv(), wcstombs(0, L"abc", 0));
	return printf("%llu %s\n", wcstombs(bytes, name, 3), bytes);
}

/* A file only for this program, and a stream on top of a number. */
EXPORT int other_ways(const char *path) {
	FILE *file = _fsopen(path, "rb", 0x10); // _SH_DENYRW
	TELL(_open(path, 0));
	while (fgetc(file) >= 0) {}
	printf("at the end %d, ", !!feof(file));
	clearerr(file);
	printf("then %d\n", !!feof(file));
	fclose(file);
	int number = _open(path, 2 | BINARY);
	file = _fdopen(number, "r+b");
	fseek(file, 0, FROM_END);
	fputs("!", file);
	printf("before %d, ", _filelength(number));
	fflush(file);
	printf("after %d\n", _filelength(number));
	fclose(file);
	TELL(_close(number));
	return 0;
}

/* Errors that a program can miss. */
EXPORT int go_on(const char *path) {
	char line[32];
	const word huge = 1ull << 33;
	FILE *file = fopen(path, "r"), *screen = (FILE *)(__iob_func() + 48);
	TELL(fprintf(file, "one %d", 1));
	TELL(fread(line, huge, huge, file));
	TELL(fwrite(line, huge, huge, file));
	printf("the last line: %s\n", fgets(line, sizeof line, file));
	fprintf(_fdopen(1, "a"), "added\n");
	setvbuf(screen, 0, 0x40, 1024);
	return printf("seen\n");
}
EXPORT int copy_all(void) {
	while (_dup(1) >= 0) {}
	return -1;
}

EXPORT int load_image(const char *path) {
	unsigned char head[4], *pixels = malloc(16);
	FILE *file = fopen(path, "rb");
	if (!file) return -1;
	if (fread(head, 1, 4, file) == 4 && head[0] == 'I' && head[1] == 'M' && head[2] == 'G') fread(pixels, 1, head[3], file);
	free(pixels);
	return fclose(file);
}
