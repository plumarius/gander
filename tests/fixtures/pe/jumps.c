/* build.sh builds it. Functions that leave an error with setjmp and longjmp, without the headers of Windows, whose setjmp only the compiler of Microsoft has. */
#define EXPORT __declspec(dllexport)
#define IMPORT __declspec(dllimport)
#define ALONE __attribute__((noinline))
typedef unsigned long long word;
IMPORT __attribute__((returns_twice)) int __intrinsic_setjmp(void *buffer, void *frame);
IMPORT __attribute__((returns_twice)) int _setjmp(void *buffer, void *frame); // of msvcrt.dll
IMPORT __attribute__((noreturn)) void longjmp(void *buffer, int value);
IMPORT void *malloc(word size);
IMPORT void free(void *at);
IMPORT void *memcpy(void *to, const void *from, word size);

struct buffer { _Alignas(16) char bytes[256]; };
static struct buffer buffer;
volatile int steps;
#define setjmp(buffer) __intrinsic_setjmp(buffer, __builtin_frame_address(0))

ALONE static void leave(int value) { steps++; longjmp(&buffer, value); }
ALONE static void before_leave(int value) { steps++; leave(value); steps = 100; }

/* The value, and how many functions it jumped over. */
EXPORT int jump(int value) {
	int got = setjmp(&buffer);
	if (got) return got * 10 + steps;
	before_leave(value);
	return -1;
}
/* It comes back to the same place until the value is 3. */
EXPORT int jump_again(void) {
	int got = _setjmp(&buffer, 0);
	if (got < 3) before_leave(got + 1);
	return got * 10 + steps;
}
EXPORT int save(void *to) { return setjmp(to); }
/* The error comes after the jump. */
EXPORT int copy_after(char *to) {
	if (setjmp(&buffer)) return memcpy(to, "too long", 8) == to;
	before_leave(1);
	return -1;
}

/* What each register has before, and what `other` puts there after setjmp. */
struct registers { word integers[8]; word vectors[20]; unsigned control; unsigned short old_control; };
static const struct registers wanted = {
	{1, 2, 3, 4, 5, 6, 7, 8}, {9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28}, 0x3f80, 0x67f, // both round down
};
static const struct registers other = {.control = 0x1f80, .old_control = 0x37f};
struct registers found;
static word stack;
#define ALL(move, vector, control, old) \
	move(rbx, 0) move(rbp, 8) move(rdi, 16) move(rsi, 24) move(r12, 32) move(r13, 40) move(r14, 48) move(r15, 56) \
	vector(xmm6, 64) vector(xmm7, 80) vector(xmm8, 96) vector(xmm9, 112) vector(xmm10, 128) vector(xmm11, 144) vector(xmm12, 160) vector(xmm13, 176) vector(xmm14, 192) \
	vector(xmm15, 208) control " 224(%%rax)\n" old " 228(%%rax)\n"
#define LOAD(name, at) "mov " #at "(%%rax), %%" #name "\n"
#define LOAD_VECTOR(name, at) "movups " #at "(%%rax), %%" #name "\n"
#define STORE(name, at) "mov %%" #name ", " #at "(%%rax)\n"
#define STORE_VECTOR(name, at) "movups %%" #name ", " #at "(%%rax)\n"
/* One bit for each register that has its value again: 8 integers, 10 vectors, MXCSR and the control word of the x87. */
EXPORT int registers(void) {
	__asm__(
		"push %%rbp\n mov %%rsp, %[stack]\n sub $32, %%rsp\n and $-16, %%rsp\n"
		"lea %[wanted], %%rax\n" ALL(LOAD, LOAD_VECTOR, "ldmxcsr", "fldcw")
		"lea %[buffer], %%rcx\n call *__imp___intrinsic_setjmp(%%rip)\n test %%eax, %%eax\n jnz 1f\n"
		"lea %[other], %%rax\n" ALL(LOAD, LOAD_VECTOR, "ldmxcsr", "fldcw")
		"lea %[buffer], %%rcx\n mov $1, %%edx\n call *__imp_longjmp(%%rip)\n"
		"1: lea %[found], %%rax\n" ALL(STORE, STORE_VECTOR, "stmxcsr", "fnstcw")
		"lea %[other], %%rax\n ldmxcsr 224(%%rax)\n fldcw 228(%%rax)\n mov %[stack], %%rsp\n pop %%rbp"
		: [stack] "+m"(stack), [found] "=m"(found), [buffer] "+m"(buffer) : [wanted] "m"(wanted), [other] "m"(other)
		: "rax", "rcx", "rdx", "r8", "r9", "r10", "r11", "rbx", "rdi", "rsi", "r12", "r13", "r14", "r15", "xmm0", "xmm1", "xmm2", "xmm3", "xmm4", "xmm5", "xmm6", "xmm7",
		  "xmm8", "xmm9", "xmm10", "xmm11", "xmm12", "xmm13", "xmm14", "xmm15", "memory", "cc");
	int kept = (found.control == wanted.control) << 18 | (found.old_control == wanted.old_control) << 19;
	for (int i = 0; i < 8; i++) kept |= (found.integers[i] == wanted.integers[i]) << i;
	for (int i = 0; i < 10; i++) kept |= (found.vectors[2 * i] == wanted.vectors[2 * i] && found.vectors[2 * i + 1] == wanted.vectors[2 * i + 1]) << (8 + i);
	return kept;
}

/* Reads "IMG", a size and so many bytes, as a library that leaves its errors with longjmp. Without `is_careful` it forgets that the memory has 16 bytes. */
ALONE static void read_pixels(const unsigned char *bytes, word size, char *pixels, int is_careful) {
	if (size < 4 || bytes[0] != 'I' || bytes[1] != 'M' || bytes[2] != 'G') leave(1);
	if (bytes[3] > size - 4) leave(2);
	if (is_careful && bytes[3] > 16) leave(3);
	memcpy(pixels, bytes + 4, bytes[3]);
}
EXPORT int read_header(const char *text) { return *text == 'I' ? 1 : (leave(1), 0); }
EXPORT int read_image(const unsigned char *bytes, word size, int is_careful) {
	char *volatile pixels = malloc(16);
	int error = setjmp(&buffer);
	if (!error) read_pixels(bytes, size, pixels, is_careful);
	free(pixels);
	return -error;
}
