/* Functions that use files with the functions of the system. Each one prints what it got, and the error when there is one. */
typedef unsigned long long word;
typedef unsigned short wide;
#define IMPORT __declspec(dllimport)
#define EXPORT __declspec(dllexport)
struct place { word error, done; unsigned low, high; void *event; };
IMPORT void *CreateFileW(const wide *path, unsigned access, unsigned share, void *security, unsigned how, unsigned flags, void *like);
IMPORT int ReadFile(void *file, void *to, unsigned size, unsigned *done, struct place *place);
IMPORT int WriteFile(void *file, const void *from, unsigned size, unsigned *done, struct place *place);
IMPORT int CloseHandle(void *handle);
IMPORT int DuplicateHandle(void *from, void *handle, void *into, void **to, unsigned access, int inherit, unsigned options);
IMPORT void *GetCurrentProcess(void);
IMPORT void *GetStdHandle(unsigned which);
IMPORT unsigned GetFileType(void *file);
IMPORT unsigned GetFileSize(void *file, unsigned *high);
IMPORT unsigned SetFilePointer(void *file, int distance, int *high, unsigned from);
IMPORT int SetFilePointerEx(void *file, long long distance, long long *to, unsigned from);
IMPORT int SetEndOfFile(void *file);
IMPORT int FlushFileBuffers(void *file);
IMPORT int LockFileEx(void *file, unsigned how, unsigned reserved, unsigned low, unsigned high, struct place *place);
IMPORT int UnlockFileEx(void *file, unsigned reserved, unsigned low, unsigned high, struct place *place);
IMPORT int GetFileInformationByHandle(void *file, unsigned *to);
IMPORT int GetFileInformationByHandleEx(void *file, int what, void *to, unsigned room);
IMPORT unsigned GetFileAttributesW(const wide *path);
IMPORT int GetFileAttributesExW(const wide *path, int level, unsigned *to);
IMPORT int DeleteFileW(const wide *path);
IMPORT int MoveFileExW(const wide *from, const wide *to, unsigned flags);
IMPORT void *CreateFileMappingW(void *file, void *security, unsigned protection, unsigned high, unsigned low, const wide *name);
IMPORT void *MapViewOfFile(void *mapping, unsigned access, unsigned high, unsigned low, word size);
IMPORT int UnmapViewOfFile(const void *at);
IMPORT int VirtualProtect(void *at, word size, unsigned access, unsigned *before);
IMPORT word VirtualQuery(const void *at, void *to, word size);
IMPORT unsigned GetFullPathNameW(const wide *path, unsigned room, wide *to, wide **name);
IMPORT unsigned GetFullPathNameA(const char *path, unsigned room, char *to, char **name);
IMPORT unsigned GetCurrentDirectoryA(unsigned room, char *to);
IMPORT unsigned GetTempPathW(unsigned room, wide *to);
IMPORT unsigned GetLastError(void);
IMPORT void SetLastError(unsigned error);
IMPORT int printf(const char *format, ...);
IMPORT void *malloc(word size);
IMPORT void free(void *at);

enum { READ = 0x80000000, WRITE = 0x40000000, NEW_ONLY = 1, NEW_ALWAYS, OLD_ONLY, OLD_OR_NEW, OLD_EMPTIED };
#define NOTHING ((void *)-1)
/* What a function gives back, and then its error. */
#define TELL(call) do { SetLastError(0); int result = !!(call); unsigned error = GetLastError(); printf("%s: %d, error %u\n", #call, result, error); } while (0)
#define OPEN(path, access, share, how) CreateFileW(path, access, share, 0, how, 0x80, 0)

EXPORT int read_all(const wide *path) {
	char bytes[16];
	unsigned done, high;
	long long at;
	void *file = OPEN(path, READ, 1, OLD_ONLY);
	if (file == NOTHING) return printf("no file, error %u\n", GetLastError()), -1;
	printf("type %u, size %u, terminal %u\n", GetFileType(file), GetFileSize(file, &high), GetFileType(GetStdHandle(-11)));
	while (ReadFile(file, bytes, 4, &done, 0) && done) printf("[%.*s] ", done, bytes);
	printf("then %u\n", done);
	printf("back to %u, ", SetFilePointer(file, -3, 0, 2));
	ReadFile(file, bytes, sizeof bytes, &done, 0);
	printf("%u bytes: %.*s\n", done, done, bytes);
	struct place place = {.low = 1};
	TELL(ReadFile(file, bytes, 2, &done, &place));
	SetFilePointerEx(file, 0, &at, 1);
	printf("%.*s, done %llu, now at %lld\n", done, bytes, place.done, at);
	place.low = 100;
	TELL(ReadFile(file, bytes, 2, &done, &place));
	TELL(SetFilePointerEx(file, -1, 0, 0));
	TELL(WriteFile(file, "x", 1, &done, 0));
	TELL(SetEndOfFile(file));
	TELL(CloseHandle(file));
	TELL(CloseHandle(file));
	TELL(ReadFile(file, bytes, 1, &done, 0));
	return 0;
}

EXPORT int write_new(const wide *path) {
	unsigned done;
	void *file = OPEN(path, WRITE, 0, NEW_ALWAYS);
	WriteFile(file, "hello world", 11, &done, 0);
	SetFilePointer(file, 5, 0, 0);
	SetEndOfFile(file);
	SetFilePointer(file, 2, 0, 1); // a hole
	WriteFile(file, "!", 1, &done, 0);
	struct place end = {.low = -1, .high = -1};
	WriteFile(file, "end", 3, &done, &end);
	TELL(FlushFileBuffers(file));
	CloseHandle(file);
	TELL(OPEN(path, WRITE, 0, NEW_ONLY) != NOTHING);
	file = OPEN(path, 4, 0, OLD_OR_NEW); // FILE_APPEND_DATA
	printf("it was there: %u\n", GetLastError());
	WriteFile(file, "+", 1, &done, 0);
	WriteFile(file, "+", 1, &done, 0);
	printf("size %u\n", GetFileSize(file, 0));
	return CloseHandle(file);
}

EXPORT int share(const wide *path) {
	void *file = OPEN(path, READ, 1, OLD_ONLY), *copy;
	char letter;
	unsigned done;
	TELL(OPEN(path, READ, 1, OLD_ONLY) != NOTHING);
	TELL(OPEN(path, WRITE, 3, OLD_ONLY) != NOTHING);
	TELL(OPEN(path, READ, 0, OLD_ONLY) != NOTHING);
	TELL(OPEN(path, 0, 0, OLD_ONLY) != NOTHING);
	TELL(OPEN(path, READ, 3, OLD_EMPTIED) != NOTHING);
	TELL(DeleteFileW(path));
	// Both have one position.
	DuplicateHandle(GetCurrentProcess(), file, GetCurrentProcess(), &copy, 0, 0, 2);
	SetFilePointer(file, 1, 0, 0);
	struct place place = {.low = 0x40000000};
	TELL(LockFileEx(file, 3, 0, 1, 0, &place));
	CloseHandle(file);
	ReadFile(copy, &letter, 1, &done, 0);
	printf("copy reads %c\n", letter);
	TELL(UnlockFileEx(copy, 0, 2, 0, &place));
	TELL(UnlockFileEx(copy, 0, 1, 0, &place));
	return CloseHandle(copy);
}

EXPORT int map(const wide *path) {
	struct { void *start, *origin; unsigned first; word size; unsigned state, access, type; } about;
	void *file = OPEN(path, READ, 1, OLD_ONLY), *mapping = CreateFileMappingW(file, 0, 2, 0, 0, 0);
	CloseHandle(file);
	const char *view = MapViewOfFile(mapping, 4, 0, 0, 0);
	TELL(MapViewOfFile(mapping, 2, 0, 0, 0)); // the mapping only reads
	TELL(MapViewOfFile(mapping, 4, 0, 1, 0));
	CloseHandle(mapping);
	VirtualQuery(view, &about, sizeof about);
	printf("%.5s, type 0x%x, access %u\n", view, about.type, about.access);
	TELL(UnmapViewOfFile(view));
	TELL(UnmapViewOfFile(view));
	SetLastError(183);
	mapping = CreateFileMappingW(NOTHING, 0, 4, 0, 0x2000, 0);
	printf("a new one, error %u. ", GetLastError());
	char *memory = MapViewOfFile(mapping, 2, 0, 0, 0);
	VirtualQuery(memory, &about, sizeof about);
	printf("access %u, first %u\n", about.access, about.first);
	memory[0x1fff] = 'z';
	UnmapViewOfFile(memory);
	memory = MapViewOfFile(mapping, 4, 0, 0, 0);
	printf("it keeps %c, and starts with %d\n", memory[0x1fff], memory[0]);
	TELL(CreateFileMappingW(NOTHING, 0, 4, 0, 0, 0));
	return 0;
}
EXPORT char after_view(const wide *path) {
	void *file = OPEN(path, READ, 1, OLD_ONLY);
	const char *view = MapViewOfFile(CreateFileMappingW(file, 0, 2, 0, 0, 0), 4, 0, 0, 0);
	UnmapViewOfFile(view);
	return *view;
}
EXPORT void *write_view(const wide *path) { return MapViewOfFile(CreateFileMappingW(OPEN(path, READ | WRITE, 0, OLD_ONLY), 0, 4, 0, 0, 0), 2, 0, 0, 0); }
EXPORT int write_under_view(const wide *path) {
	unsigned done;
	void *file = OPEN(path, READ | WRITE, 0, OLD_ONLY);
	MapViewOfFile(CreateFileMappingW(file, 0, 2, 0, 0, 0), 4, 0, 0, 0);
	return WriteFile(file, "x", 1, &done, 0);
}

static void *view_of(const wide *path) {
	void *file = OPEN(path, READ, 7, OLD_ONLY), *view = MapViewOfFile(CreateFileMappingW(file, 0, 2, 0, 0, 0), 4, 0, 0, 0);
	return CloseHandle(file), view;
}
EXPORT int delete_under_view(const wide *path) { return view_of(path) ? DeleteFileW(path) : -1; }
EXPORT int protect_view(const wide *path) {
	unsigned before;
	return VirtualProtect(view_of(path), 1, 4, &before);
}
/* A handle that only asks about the file forbids nothing. */
EXPORT int delete_asked(const wide *path) { return OPEN(path, 0, 0, OLD_ONLY) == NOTHING ? -1 : DeleteFileW(path); }
EXPORT int replace_open(const wide *path) {
	CloseHandle(OPEN(L"new.txt", WRITE, 0, NEW_ALWAYS));
	return OPEN(path, READ, 1, OLD_ONLY) == NOTHING ? -1 : MoveFileExW(L"new.txt", path, 1);
}

EXPORT int describe(const wide *path) {
	unsigned about[13], size;
	word long_about[5];
	void *file = OPEN(path, 0, 7, OLD_ONLY);
	GetFileInformationByHandle(file, about);
	printf("attributes 0x%x, written 0x%llx, size %u, names %u\n", about[0], (word)about[6] << 32 | about[5], about[9], about[10]);
	GetFileInformationByHandleEx(file, 1, long_about, 24);
	printf("size %llu\n", long_about[1]);
	TELL(GetFileInformationByHandleEx(file, 1, long_about, 23));
	TELL(ReadFile(file, about, 1, &size, 0));
	GetFileAttributesExW(path, 0, about);
	printf("attributes 0x%x and 0x%x, size %u\n", about[0], GetFileAttributesW(path), about[8]);
	return CloseHandle(file);
}
EXPORT unsigned attributes(const wide *path) { return GetFileAttributesW(path); }

EXPORT int move(const wide *path) {
	static const wide other[] = L"C:\\other.txt";
	TELL(MoveFileExW(path, other, 0));
	TELL(MoveFileExW(path, other, 0));
	CloseHandle(OPEN(path, WRITE, 0, NEW_ALWAYS));
	TELL(MoveFileExW(other, path, 0));
	TELL(MoveFileExW(other, path, 1));
	TELL(DeleteFileW(path));
	TELL(DeleteFileW(path));
	return 0;
}

EXPORT int names(void) {
	static const char *const paths[] = {"a.txt", "..\\data//./Foto.png", "c:\\x\\..\\y\\", "\\z", "C:q", "x\\y\\..", "a\\.", ".."};
	char text[64], *name;
	wide letters[64], *last;
	for (int i = 0; i < 8; i++) {
		unsigned size = GetFullPathNameA(paths[i], sizeof text, text, &name);
		printf("%s: %u, %s, %s\n", paths[i], size, text, name);
	}
	printf("%u ", GetFullPathNameW(L"a\x00e9", 5, letters, 0));
	printf("%u ", GetFullPathNameW(L"a\x00e9", 6, letters, &last));
	printf("%d\n", (int)(last - letters));
	printf("%u ", GetCurrentDirectoryA(3, text));
	printf("%u %s\n", GetCurrentDirectoryA(4, text), text);
	printf("%u %ls\n", GetTempPathW(64, letters), letters);
	return 0;
}

/* With FILE_FLAG_OVERLAPPED, only what reads and writes needs to wait. */
EXPORT int open_for_later(const wide *path) {
	char letter;
	unsigned done;
	void *file = CreateFileW(path, READ, 1, 0, OLD_ONLY, 0x40000000, 0);
	const char *view = MapViewOfFile(CreateFileMappingW(file, 0, 2, 0, 0, 0), 4, 0, 0, 0);
	printf("size %u, starts with %c\n", GetFileSize(file, 0), view[0]);
	return ReadFile(file, &letter, 1, &done, 0);
}

/* A format with a size that it believes. */
EXPORT int load_image(const wide *path) {
	unsigned char head[4], *pixels = malloc(16);
	unsigned done;
	void *file = OPEN(path, READ, 1, OLD_ONLY);
	if (file == NOTHING) return -1;
	if (ReadFile(file, head, 4, &done, 0) && done == 4 && head[0] == 'I' && head[1] == 'M' && head[2] == 'G') ReadFile(file, pixels, head[3], &done, 0);
	free(pixels);
	return CloseHandle(file);
}
