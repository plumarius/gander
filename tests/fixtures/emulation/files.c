/* What a program sees of its files. `report` prints the same on a real system, in a folder with only notes.txt. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/uio.h>
#include <unistd.h>

#define NOTES "notes.txt"
/* The result, or the error. */
static long of(long result) { return result < 0 ? -errno : result; }

static void streams(void) {
	char line[64], bytes[16] = {0};
	FILE *file = fopen("./" NOTES, "r");
	while (fgets(line, sizeof line, file)) printf("[%s]", line);
	printf(" %d %ld\n", feof(file) != 0, ftell(file));
	fseek(file, -7, SEEK_END);
	size_t count = fread(bytes, 1, sizeof bytes, file);
	printf("%zu %s %ld", count, bytes, ftell(file));
	rewind(file);
	printf(" %c", fgetc(file));
	printf("%c", fgetc(file));
	printf(" %ld", ftell(file));
	printf(" %d\n", fclose(file));
}

static void descriptors(void) {
	char bytes[8] = {0}, more[8] = {0};
	struct stat about, same;
	int file = open(NOTES, O_RDONLY), twin = dup(file), other = open(".//" NOTES, O_RDONLY | O_CLOEXEC);
	stat(NOTES, &about);
	printf("%d %d %d %d\n", S_ISREG(about.st_mode), (int)about.st_nlink, file, other);
	fstat(other, &same);
	printf("%ld %d\n", (long)same.st_size, about.st_ino == same.st_ino);
	read(file, bytes, 5);
	read(twin, more, 5);
	printf("%s|%s| %ld %ld\n", bytes, more, (long)lseek(file, 0, SEEK_CUR), (long)lseek(other, 0, SEEK_CUR));
	long count = pread(file, bytes, 6, 11);
	printf("%ld %s %ld\n", count, bytes, (long)lseek(file, 0, SEEK_CUR));
	struct iovec parts[2] = {{bytes, 3}, {more, 4}};
	count = readv(other, parts, 2);
	printf("%ld %.3s %.4s\n", count, bytes, more);
	printf("%d %d %d\n", fcntl(file, F_GETFD), fcntl(other, F_GETFD), fcntl(other, F_GETFL) & O_ACCMODE);
	close(file);
	printf("%ld %ld\n", of(read(file, bytes, 1)), of(read(twin, bytes, 1)));
	printf("%d", open(NOTES, O_RDONLY) == file);
	printf(" %d", fcntl(other, F_DUPFD, 20));
	printf(" %d\n", fcntl(other, F_DUPFD_CLOEXEC, 20));
	close(file), close(twin), close(other), close(20), close(21);
}

static void maps(void) {
	int file = open(NOTES, O_RDONLY);
	struct stat about;
	fstat(file, &about);
	char *all = mmap(0, about.st_size, PROT_READ | PROT_WRITE, MAP_PRIVATE, file, 0);
	close(file);
	int zeros = 0;
	for (int i = about.st_size; i < 4096; i++) zeros += all[i] == 0;
	all[0] = 'F';
	printf("%.10s %d", all, zeros);
	printf(" %d\n", munmap(all, about.st_size));
}

static void show(const char *path) {
	char bytes[64];
	int file = open(path, O_RDONLY);
	int size = file < 0 ? 0 : read(file, bytes, sizeof bytes);
	printf("%s %ld:", path, of(file) < 0 ? of(file) : 0);
	for (int i = 0; i < size; i++) printf(bytes[i] ? "%c" : "\\0", bytes[i]);
	printf("\n");
	if (file >= 0) close(file);
}

static void writes(void) {
	char bytes[8] = {0};
	FILE *file = fopen("made.txt", "w+");
	fprintf(file, "%s %d", "number", 5);
	fseek(file, 7, SEEK_SET);
	fread(bytes, 1, 1, file);
	fclose(file);
	show("made.txt");
	file = fopen("made.txt", "a");
	fputs(" more", file);
	printf("%s %ld\n", bytes, ftell(file));
	fclose(file);
	int raw = open("made.txt", O_WRONLY);
	pwrite(raw, "N", 1, 0);
	lseek(raw, 3, SEEK_END);
	struct iovec parts[2] = {{"a", 1}, {"bc", 2}};
	long count = writev(raw, parts, 2);
	printf("%ld %ld\n", count, (long)lseek(raw, 0, SEEK_CUR));
	show("made.txt");
	printf("%d", ftruncate(raw, 4));
	printf(" %d", fsync(raw));
	printf(" %d\n", close(raw));
	show("made.txt");
}

static void names(void) {
	char bytes[8] = {0};
	int file = open("made.txt", O_RDWR);
	struct stat about;
	printf("%d", access("made.txt", R_OK | W_OK));
	printf(" %d", rename("made.txt", "other.txt"));
	printf(" %ld", of(access("made.txt", F_OK)));
	printf(" %ld\n", of(access("other.txt", X_OK)));
	printf("%d", unlink("other.txt"));
	fstat(file, &about);
	pwrite(file, "still", 5, 4);
	pread(file, bytes, 7, 2);
	printf(" %d %s %ld\n", (int)about.st_nlink, bytes, of(open("other.txt", O_RDONLY)));
	close(file);
	show("other.txt");
}

static void errors(void) {
	char bytes[8];
	int reads = open(NOTES, O_RDONLY), writes = open("new.txt", O_WRONLY | O_CREAT | O_TRUNC, 0644);
#define TELL(call) printf("%ld ", of((long)(call)))
	TELL(write(reads, "a", 1)), TELL(read(writes, bytes, 1)), TELL(close(-1));
	TELL(lseek(reads, -1, SEEK_SET)), TELL(lseek(reads, 0, 9)), TELL(ftruncate(reads, 0));
	TELL(open(NOTES, O_RDWR | O_CREAT | O_EXCL, 0644)), TELL(open(NOTES, O_RDONLY | O_DIRECTORY));
	TELL(read(reads, NULL, 1)), TELL(open("", O_RDONLY)), TELL(dup3(reads, reads, 0));
	TELL(readlink(NOTES, bytes, sizeof bytes)), TELL(isatty(reads));
	TELL(mmap(0, 4096, PROT_READ, MAP_PRIVATE, writes, 0)), TELL(mmap(0, 0, PROT_READ, MAP_PRIVATE, reads, 0));
	printf("\n");
	close(reads), close(writes);
	unlink("new.txt");
}

/* What the program prints goes to a file for a moment. */
static void output(void) {
	fflush(stdout);
	int file = open("out.txt", O_WRONLY | O_CREAT | O_TRUNC, 0644), saved = dup(1);
	dup2(file, 1), close(file);
	printf("in the file\n");
	fflush(stdout);
	dup2(saved, 1), close(saved);
	show("out.txt");
}

int report(void) {
	streams(), descriptors(), maps(), writes(), names(), errors(), output();
	return 0;
}

/* -1: there is no file. */
int count_lines(const char *path) {
	FILE *file = fopen(path, "r");
	if (!file) return -1;
	int lines = 0;
	for (int c; (c = fgetc(file)) != EOF;) lines += c == '\n';
	fclose(file);
	return lines;
}
/* The file can be there already. */
void add_line(const char *path) {
	FILE *file = fopen(path, "a");
	fputs("one more\n", file);
	fclose(file);
}
int size_of(const char *path) {
	struct stat about;
	return stat(path, &about) ? -errno : about.st_size;
}
int after_map(const char *path) {
	volatile char *bytes = mmap(0, 8192, PROT_READ, MAP_PRIVATE, open(path, O_RDONLY), 0);
	return bytes[4095] + bytes[4096];
}

/* "IMG", how many colors there are, and the colors. The size is not checked. */
int load_image(const char *path) {
	unsigned char head[4], *colors = malloc(16);
	FILE *file = fopen(path, "rb");
	int result = 0;
	if (fread(head, 1, 4, file) == 4 && !memcmp(head, "IMG", 3)) {
		fread(colors, 1, head[3], file);
		result = colors[0];
	}
	fclose(file);
	free(colors);
	return result;
}

/* What the first file has. The user can say which descriptor it gets. */
int first_of_two(const char *first, const char *second) {
	char byte = 0;
	int one = open(first, O_RDONLY), two = open64(second, O_RDONLY);
	read(one, &byte, 1);
	return byte + 1000 * (one == two);
}
int read_page(const char *path, char *to) { return read(open(path, O_RDONLY), to, 8192); }
int write_new(const char *path) {
	FILE *file = fopen(path, "w");
	return file ? fputs("text", file) + fclose(file) : -errno;
}
/* The memory is the file, so both change. */
int change_shared(const char *path) {
	int writes = open(path, O_RDWR), reads = open(path, O_RDONLY);
	volatile char *bytes = mmap(0, 4096, PROT_READ, MAP_SHARED, reads, 0);
	pwrite(writes, "X", 1, 0);
	return bytes[0];
}
int change_later(const char *path) {
	volatile char *bytes = mmap(0, 4096, PROT_READ, MAP_SHARED, open(path, O_RDONLY), 0);
	pwrite(open(path, O_RDWR), "X", 1, 0);
	return bytes[0];
}
/* `open` fails, so the file stays as it is. */
int open_too_many(const char *path) {
	struct stat about;
	while (open(path, O_RDONLY) >= 0);
	int error = errno, result = open(path, O_WRONLY | O_TRUNC);
	stat(path, &about);
	return error * 1000 + about.st_size + (result >= 0);
}
/* It has the name of a function of libc, and is another one. */
__attribute__((noipa)) int creat(const char *path, mode_t mode) { return path[0] + mode; }
int own_creat(void) { return creat("a", 1); }

int main(void) { return report(); }
