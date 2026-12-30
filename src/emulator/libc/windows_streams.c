/*
 * `fopen` and the other functions with a FILE, on top of the ones with a number. The program only has an address, where there is nothing, so it stops when it looks
 * inside, or when it uses a file that it closed. They are made from what the manuals of Microsoft say.
 */
#include "windows_descriptors.h"
#include <stdio.h>

enum { MOST = 512, ROOM = 4096, ONE_AT_ONCE = 1 };
struct stream {
	uint8_t is_open, can_read, can_write, is_at_end, has_failed, did_read;
	/* The program put a letter back that was not there, so gander does not know the position of a text. */
	uint8_t was_changed;
	/* What is in the buffer: what the program wrote, or what it did not read yet, from `at` to `end`. */
	uint8_t is_writing, owns_buffer;
	int number;
	char *buffer;
	size_t room, at, end;
	/* Where the buffer starts in the file. */
	int64_t start;
};
static struct stream streams[MOST] = {
	{1, .can_read = 1, .number = 0, .room = ROOM}, {1, .can_write = 1, .number = 1, .room = ONE_AT_ONCE}, {1, .can_write = 1, .number = 2, .room = ONE_AT_ONCE},
};
/* This is the only place that knows what an address is. */
static struct stream *stream_of(void *file) {
	size_t at = (char *)file - (char *)STREAM(0), size = (char *)STREAM(1) - (char *)STREAM(0);
	return at % size || at / size >= MOST || !streams[at / size].is_open ? gander_unknown() : &streams[at / size];
}

static int flush(struct stream *file) {
	size_t size = file->is_writing ? file->at : 0;
	if (file->is_writing) file->is_writing = file->at = 0;
	return size && windows__write(file->number, file->buffer, size) != (int)size ? file->has_failed = 1, EOF : 0;
}
static int is_text(const struct stream *file) {
	struct descriptor *under = gander_descriptor(file->number);
	return under && under->is_text;
}
static void need_buffer(struct stream *file) {
	if (!file->buffer) file->buffer = malloc(file->room), file->owns_buffer = 1;
}
/* A program has to say where it goes on when it writes after it read, and the other way round. */
static int start(struct stream *file, int writes) {
	if (!(writes ? file->can_write : file->can_read)) return errno = EBADF, file->has_failed = 1, 0;
	if (writes ? file->at < file->end : file->is_writing && file->at) gander_unknown();
	if (writes != file->is_writing) file->at = file->end = 0, file->is_writing = writes;
	return 1;
}
static size_t get(struct stream *file, char *to, size_t size) {
	size_t done = 0;
	if (!start(file, 0)) return 0;
	while (done < size) {
		size_t left = size - done, ready = file->end - file->at;
		if (ready) {
			if (left > ready) left = ready;
			simulated_memcpy(to + done, file->buffer + file->at, left);
			file->at += left, done += left;
			continue;
		}
		// What is as large as the buffer goes to the program at once, so the system stops at the first byte that has no room.
		int is_large = left >= file->room;
		if (!is_large) need_buffer(file);
		struct descriptor *under = gander_descriptor(file->number);
		file->start = !is_large && under && under->is_text && !under->is_ended && !windows__isatty(file->number) ? windows__telli64(file->number) : 0;
		int got = windows__read(file->number, is_large ? to + done : file->buffer, is_large ? left > INT_MAX ? INT_MAX : left : file->room);
		file->at = file->end = file->was_changed = 0;
		if (got <= 0) return *(got ? &file->has_failed : &file->is_at_end) = 1, done;
		file->did_read = 1;
		if (is_large) done += got;
		else file->end = got;
	}
	return done;
}
static size_t put(struct stream *file, const char *from, size_t size) {
	if (!start(file, 1)) return 0;
	if (file->at + size > file->room && flush(file)) return 0;
	file->is_writing = 1;
	if (size < file->room) return need_buffer(file), simulated_memcpy(file->buffer + file->at, from, size), file->at += size, size;
	for (size_t done = 0; done < size;) {
		int now = size - done > INT_MAX ? INT_MAX : size - done;
		if (windows__write(file->number, from + done, now) != now) return file->has_failed = 1, done;
		done += now;
	}
	return size;
}
int gander_put(void *file, const char *text, size_t size) { return put(stream_of(file), text, size) == size; }

/*
 * To open and close them.
 */
/* What `rb+` asks for. -1: nothing that `fopen` knows. */
static int flags_of(const char *mode) {
	int flags = *mode == 'r' ? ONLY_READS : *mode == 'w' ? ONLY_WRITES | CREATING | EMPTYING : *mode == 'a' ? ONLY_WRITES | CREATING | APPENDING : -1;
	if (flags < 0) return -1;
	for (const char *at = mode + 1; *at; at++) {
		if (*at == '+') flags = flags & ~ONLY_WRITES | BOTH;
		else if (*at == 'b') flags |= BINARY;
		else if (*at == 't') flags |= TEXT;
		else if (*at == 'x' && *mode == 'w') flags |= ONLY_NEW;
		else if (!strchr("cnSRN ", *at)) gander_unknown(); // such as `ccs=UTF-8`, and to delete the file at the end
	}
	return (flags & TEXT) && (flags & BINARY) ? -1 : flags;
}
/* The user sees at once what goes to the terminal, also when the program ends before it empties its buffer. */
static size_t room_of(const struct stream *file, size_t wanted) { return file->can_write && windows__isatty(file->number) ? ONE_AT_ONCE : wanted; }
static void *add(int number, int flags) {
	for (int i = 0; i < MOST; i++) if (!streams[i].is_open) {
		int access = flags & (ONLY_WRITES | BOTH);
		streams[i] = (struct stream){1, access != ONLY_WRITES, access != ONLY_READS, .number = number};
		streams[i].room = room_of(&streams[i], ROOM);
		return STREAM(i);
	}
	return errno = EMFILE, (void *)0;
}
static void *open_stream(const char *path, const char *mode, int sharing) {
	enum { CAN_WRITE = 0x80 };
	int flags = path && mode ? flags_of(mode) : -1;
	if (flags < 0) return errno = EINVAL, (void *)0;
	int number = gander_open_descriptor(gander_checked(path), flags, sharing, CAN_WRITE);
	void *made = number < 0 ? 0 : add(number, flags);
	if (!made && number >= 0) windows__close(number);
	return made;
}
/* A path and a mode in UTF-16. */
#define WIDE(path, mode) \
	char bytes[LONGEST_PATH], letters[32]; \
	if (path) gander_as_bytes(bytes, path); \
	if (mode && !windows_WideCharToMultiByte(UTF8, 0, mode, -1, letters, sizeof letters, 0, 0)) gander_unknown();
static void *open_wide(const wide *path, const wide *mode, int sharing) {
	WIDE(path, mode)
	return open_stream(path ? bytes : 0, mode ? letters : 0, sharing);
}
static int shut(struct stream *file) {
	int result = flush(file);
	if (file->owns_buffer) free(file->buffer);
	if (windows__close(file->number)) result = EOF;
	return *file = (struct stream){0}, result;
}
FUNCTION(void *, fopen)(const char *path, const char *mode) { return open_stream(path, mode, SHARED); }
FUNCTION(void *, _wfopen)(const wide *path, const wide *mode) { return open_wide(path, mode, SHARED); }
FUNCTION(void *, _fsopen)(const char *path, const char *mode, int sharing) { return open_stream(path, mode, sharing); }
FUNCTION(void *, _wfsopen)(const wide *path, const wide *mode, int sharing) { return open_wide(path, mode, sharing); }
FUNCTION(int, fopen_s)(void **to, const char *path, const char *mode) { return !to ? errno = EINVAL : (*to = open_stream(path, mode, SAFE)) ? 0 : errno; }
FUNCTION(int, _wfopen_s)(void **to, const wide *path, const wide *mode) { return !to ? errno = EINVAL : (*to = open_wide(path, mode, SAFE)) ? 0 : errno; }
FUNCTION(void *, _fdopen)(int number, const char *mode) {
	struct descriptor *file = gander_descriptor(number);
	int flags = mode ? flags_of(mode) : -1;
	if (!file) return 0;
	if (flags < 0) return errno = EINVAL, (void *)0;
	if (file->is_text != !(flags & BINARY)) gander_unknown(); // the manual does not say which of the two wins
	return file->appends |= flags & APPENDING, add(number, flags);
}
FUNCTION(void *, _wfdopen)(int number, const wide *mode) { WIDE((const wide *)0, mode) return windows__fdopen(number, mode ? letters : 0); }
FUNCTION(int, fclose)(void *file) { return file ? shut(stream_of(file)) : (errno = EINVAL, EOF); }
/* The new file has the old address. */
FUNCTION(void *, freopen)(const char *path, const char *mode, void *file) {
	struct stream *old = stream_of(file);
	int number = old->number;
	shut(old);
	void *made = open_stream(path, mode, SHARED);
	if (!made) return 0;
	struct stream *new = stream_of(made), opened = *new;
	*new = (struct stream){0}, *old = opened;
	if (opened.number != number) windows__dup2(opened.number, number), windows__close(opened.number), old->number = number;
	return file;
}
FUNCTION(void *, _wfreopen)(const wide *path, const wide *mode, void *file) { WIDE(path, mode) return windows_freopen(path ? bytes : 0, mode ? letters : 0, file); }
FUNCTION(int, freopen_s)(void **to, const char *path, const char *mode, void *file) { return !to ? errno = EINVAL : (*to = windows_freopen(path, mode, file)) ? 0 : errno; }

FUNCTION(void *, __acrt_iob_func)(unsigned number) { return STREAM(number); }
FUNCTION(void *, __iob_func)(void) { return STREAM(0); }
FUNCTION(int, _fileno)(void *file) { return file ? stream_of(file)->number : (errno = EINVAL, -1); }
/* There is one thread, so nobody waits. */
FUNCTION(void, _lock_file)(void *file) { stream_of(file); }
ALSO(_unlock_file, _lock_file)

/*
 * To read and write.
 */
/* 0: also when it is more than there can be, which is an error. */
static size_t bytes_of(size_t size, size_t count) { size_t all; return __builtin_mul_overflow(size, count, &all) ? errno = EINVAL, 0 : all; }
FUNCTION(size_t, fread)(void *to, size_t size, size_t count, void *file) { size_t all = bytes_of(size, count); return all ? get(stream_of(file), to, all) / size : 0; }
FUNCTION(size_t, fwrite)(const void *from, size_t size, size_t count, void *file) { size_t all = bytes_of(size, count); return all ? put(stream_of(file), from, all) / size : 0; }
FUNCTION(int, fgetc)(void *file) { uint8_t letter; return get(stream_of(file), (char *)&letter, 1) ? letter : EOF; }
FUNCTION(int, getchar)(void) { return windows_fgetc(STREAM(0)); }
FUNCTION(int, fputc)(int letter, void *file) { return put(stream_of(file), &(char){letter}, 1) ? (uint8_t)letter : EOF; }
FUNCTION(int, putchar)(int letter) { return windows_fputc(letter, STREAM(1)); }
FUNCTION(int, fputs)(const char *text, void *file) { size_t size = simulated_strlen(text); return put(stream_of(file), text, size) == size ? 0 : EOF; }
FUNCTION(int, puts)(const char *text) { return windows_fputs(text, STREAM(1)) || windows_putchar('\n') == EOF ? EOF : 0; }
ALSO(getc, fgetc) ALSO(putc, fputc)
FUNCTION(char *, fgets)(char *to, int size, void *from) {
	struct stream *file = stream_of(from);
	int done = 0;
	if (!to || size <= 0) return errno = EINVAL, (char *)0;
	while (done < size - 1) {
		// The first letter fills the buffer, and then the rest of the line is there.
		if (!get(file, to + done, 1)) {
			if (!done || !file->is_at_end) return 0;
			break;
		}
		if (to[done++] == '\n') break;
		size_t ready = file->end - file->at, left = size - 1 - done;
		char *found = ready ? memchr(file->buffer + file->at, '\n', ready) : 0;
		if (found) ready = found + 1 - (file->buffer + file->at);
		done += get(file, to + done, ready < left ? ready : left);
		if (found && ready <= left) break;
	}
	return to[done] = 0, to;
}
FUNCTION(int, ungetc)(int letter, void *from) {
	struct stream *file = stream_of(from);
	if (letter == EOF || !file->can_read) return EOF;
	start(file, 0);
	need_buffer(file);
	if (!file->did_read || !file->at && file->end) return gander_unknown(), EOF; // before the first letter, or the second time
	if (!file->at) file->at = file->end = file->was_changed = 1;
	if (file->buffer[--file->at] != (char)letter) file->was_changed = 1;
	file->buffer[file->at] = letter;
	return file->is_at_end = 0, (uint8_t)letter;
}
/* Letters of UTF-16: both bytes in a file that is not a text, and one in a text. gander only knows the ones of ASCII there. */
FUNCTION(int, fputwc)(wide letter, void *to) {
	struct stream *file = stream_of(to);
	if (is_text(file)) return letter < 0x80 ? windows_fputc(letter, to) < 0 ? 0xffff : letter : (intptr_t)gander_unknown();
	return put(file, (char *)&letter, 2) == 2 ? letter : 0xffff;
}
FUNCTION(int, fgetwc)(void *from) {
	struct stream *file = stream_of(from);
	wide letter = 0;
	if (get(file, (char *)&letter, is_text(file) ? 1 : 2) < (is_text(file) ? 1 : 2)) return 0xffff;
	return is_text(file) && letter >= 0x80 ? (intptr_t)gander_unknown() : letter;
}
FUNCTION(int, fputws)(const wide *text, void *to) {
	while (*text) if (windows_fputwc(*text++, to) == 0xffff) return EOF;
	return 0;
}
ALSO(putwc, fputwc) ALSO(getwc, fgetwc)

/*
 * Where the program is in the file. In a text it is not how many letters the program read.
 */
FUNCTION(int64_t, _ftelli64)(void *from) {
	struct stream *file = stream_of(from);
	flush(file);
	int64_t now = windows__telli64(file->number), left = file->end - file->at;
	if (now < 0 || !left) return now;
	if (!is_text(file)) return now >= left ? now - left : (intptr_t)gander_unknown();
	// Each LF of the buffer has a CR before it in the file. If one had none, Windows computes another number, and the manual does not say which.
	size_t all = 0, later = 0;
	for (size_t i = 0; i < file->end; i++) if (file->buffer[i] == '\n') all++, later += i >= file->at;
	if (file->was_changed || now - file->start != file->end + all) return (intptr_t)gander_unknown();
	return now - left - later;
}
FUNCTION(small, ftell)(void *file) { int64_t at = windows__ftelli64(file); return at > INT_MAX ? (intptr_t)gander_unknown() : at; }
FUNCTION(int, _fseeki64)(void *to, int64_t distance, int from) {
	struct stream *file = stream_of(to);
	if (from < SEEK_SET || from > SEEK_END) return errno = EINVAL, -1;
	if (flush(file)) return -1;
	if (from == SEEK_CUR) distance += windows__ftelli64(to);
	if (windows__lseeki64(file->number, distance, from == SEEK_CUR ? SEEK_SET : from) < 0) return -1;
	file->at = file->end = file->is_at_end = file->did_read = 0;
	return 0;
}
FUNCTION(int, fseek)(void *file, small distance, int from) { return windows__fseeki64(file, distance, from); }
FUNCTION(void, rewind)(void *file) { windows__fseeki64(file, 0, SEEK_SET), stream_of(file)->has_failed = 0; }
FUNCTION(int, fgetpos)(void *file, int64_t *to) { return to ? -((*to = windows__ftelli64(file)) < 0) : (errno = EINVAL, -1); }
FUNCTION(int, fsetpos)(void *file, const int64_t *at) { return at ? windows__fseeki64(file, *at, SEEK_SET) : (errno = EINVAL, -1); }

FUNCTION(int, feof)(void *file) { return stream_of(file)->is_at_end; }
FUNCTION(int, ferror)(void *file) { return stream_of(file)->has_failed; }
FUNCTION(void, clearerr)(void *file) { stream_of(file)->is_at_end = stream_of(file)->has_failed = 0; }
FUNCTION(int, fflush)(void *file) {
	if (file) return flush(stream_of(file));
	int result = 0;
	for (int i = 0; i < MOST; i++) if (streams[i].is_open && flush(&streams[i])) result = EOF;
	return result;
}
FUNCTION(int, setvbuf)(void *from, char *buffer, int mode, size_t size) {
	enum { FULL = 0, NONE = 4, LINES = 0x40 };
	struct stream *file = stream_of(from);
	if (mode != NONE && (mode != FULL && mode != LINES || size < 2 || size > INT_MAX)) return errno = EINVAL, -1;
	if (file->at || file->end) return gander_unknown(), -1; // it is only for before the first letter
	if (file->owns_buffer) free(file->buffer);
	file->owns_buffer = 0, file->buffer = mode == NONE ? 0 : buffer, file->room = mode == NONE ? ONE_AT_ONCE : room_of(file, size);
	return 0;
}
FUNCTION(void, setbuf)(void *file, char *buffer) { windows_setvbuf(file, buffer, buffer ? 0 : 4, 512); }
