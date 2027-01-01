/*
 * Bugs that need a long text, a large number in a text, a number that the program changes before it compares it, or one of a small range, for the fuzzer.
 * zig cc -target x86_64-linux-gnu -O1 -g -fno-unroll-loops -fno-builtin -fno-sanitize=all -ffile-prefix-map=$PWD=/src -nostdlib -shared fuzz_long.c -o fuzz_long.so
 */
typedef unsigned long size_t;
void *malloc(size_t size);
int memcmp(const void *a, const void *b, size_t size);

/* A name of small letters goes to 1024 bytes. */
int copy_name(const char *data, size_t size) {
  char *name = malloc(1024);
  size_t i = 0;
  for (; i < size && data[i] >= 'a' && data[i] <= 'z'; i++) name[i] = data[i];
  return i;
}

static int hex(char digit) { return digit >= '0' && digit <= '9' ? digit - '0' : digit >= 'a' && digit <= 'f' ? digit - 'a' + 10 : -1; }

/* "<", bytes such as %20, and ">". It counts them only when all of them are right, and has place for 64. */
int read_escapes(const char *data, size_t size) {
  if (size < 2 || data[0] != '<') return -1;
  size_t count = 0;
  for (size_t at = 1; data[at] != '>'; at += 3, count++) {
    if (size - at < 4 || data[at] != '%' || hex(data[at + 1]) < 0 || hex(data[at + 2]) < 0) return -2;
  }
  char *bytes = malloc(64);
  for (size_t i = 0; i < count; i++) bytes[i] = hex(data[2 + 3 * i]) << 4 | hex(data[3 + 3 * i]);
  return count;
}

/* "size=" and a number of 16 bits. One more than 65535 is 0. */
int read_size(const char *data, size_t size) {
  if (size < 7 || memcmp(data, "size=", 5) != 0) return -1;
  unsigned count = 0;
  size_t at = 5;
  for (; at < size && data[at] >= '0' && data[at] <= '9'; at++) count = count * 10 + data[at] - '0';
  if (at == size || data[at] != '\n' || count > 65535) return -2;
  char *bytes = malloc((unsigned short)(count + 1));
  bytes[count] = 0;
  return count;
}

/* The compiler cannot know them, or it takes them away from the number to compare. */
volatile unsigned key = 0x5a3c9611, base = 0x01357911;

/* Two numbers that it changes before it compares them. The second one has its first byte first. */
int read_hidden(const unsigned char *data, size_t size) {
  if (size < 8) return -1;
  unsigned first = data[0] | data[1] << 8 | data[2] << 16 | (unsigned)data[3] << 24;
  unsigned second = (unsigned)data[4] << 24 | data[5] << 16 | data[6] << 8 | data[7];
  if ((first ^ key) != 0x11223344) return -2;
  if (second + base != 0x7a7b0c0d) return -3;
  return data[size];
}

/* Each one reads after the data only when the number less 0x31323334 is from 0 to 5. In assembly, because the compiler can choose another jump. */
#define RANGE(jump, is_right_to_jump) \
  int range_##jump(const unsigned char *data, size_t size) { \
    if (size < 8) return -1; \
    unsigned number = *(const unsigned *)(data + 4) - 0x31323334; \
    if ((int)number < 0) return -2; \
    __asm__ goto("cmp $5, %0\n" #jump " %l1" : : "r"(number) : "cc" : jumped); \
    return is_right_to_jump ? 0 : data[size]; \
  jumped: \
    return is_right_to_jump ? data[size] : 0; \
  }
RANGE(ja, 0)
RANGE(jle, 1)
