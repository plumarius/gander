/*
 * setjmp and longjmp, for programs of Windows. They are made from what the manuals of Microsoft say.
 * Windows also runs the destructors and the `__finally` blocks of the functions between the two. Nothing here does, because that needs the tables to walk the stack.
 */
#include "windows.h"

/*
 * Where the buffer keeps each register that a function has to leave as it was. The program gives 256 bytes, and only these two functions read them.
 * `mov` works for the first ones, and `movups` for the others.
 */
#define INTEGERS(move) move(rbx, 0) move(rbp, 8) move(rdi, 16) move(rsi, 24) move(r12, 32) move(r13, 40) move(r14, 48) move(r15, 56)
#define STACK "64(%rcx)"
#define PLACE "72(%rcx)"
/* How SSE and the x87 round, and which errors they ignore. */
#define CONTROL "80(%rcx)"
#define OLD_CONTROL "84(%rcx)"
#define VECTORS(move) move(xmm6, 96) move(xmm7, 112) move(xmm8, 128) move(xmm9, 144) move(xmm10, 160) move(xmm11, 176) move(xmm12, 192) move(xmm13, 208) move(xmm14, 224) move(xmm15, 240)

#define KEEP(name, at) "mov %" #name ", " #at "(%rcx)\n"
#define BRING(name, at) "mov " #at "(%rcx), %" #name "\n"
#define KEEP_VECTOR(name, at) "movups %" #name ", " #at "(%rcx)\n"
#define BRING_VECTOR(name, at) "movups " #at "(%rcx), %" #name "\n"

/* The compiler also gives it the frame of the function, which only the tables need. */
__attribute__((naked)) FUNCTION(int, __intrinsic_setjmp)(void *buffer, void *frame) {
	__asm__(
		INTEGERS(KEEP)
		"lea 8(%rsp), %rax\n" // the stack after the return
		"mov %rax, " STACK "\n"
		"mov (%rsp), %rax\n"
		"mov %rax, " PLACE "\n"
		"stmxcsr " CONTROL "\n"
		"fnstcw " OLD_CONTROL "\n"
		VECTORS(KEEP_VECTOR)
		"xor %eax, %eax\n"
		"ret");
}
ALSO(_setjmp, __intrinsic_setjmp) ALSO(setjmp, __intrinsic_setjmp) ALSO(_setjmpex, __intrinsic_setjmp) ALSO(__intrinsic_setjmpex, __intrinsic_setjmp)

/* `setjmp` returns again, with `value`, or with 1 when it is 0. A buffer of zeros is one that no `setjmp` filled, so the program stops at its call.
 * gander finds the last instruction by its name, to stop after a jump. */
__attribute__((naked)) FUNCTION(void, longjmp)(void *buffer, int value) {
	__asm__(
		"cmpq $0, " PLACE "\n"
		"jne 1f\n"
		"call gander_unknown@PLT\n"
		"1:\n"
		INTEGERS(BRING)
		VECTORS(BRING_VECTOR)
		"ldmxcsr " CONTROL "\n"
		"fldcw " OLD_CONTROL "\n"
		"mov %edx, %eax\n"
		"cmp $1, %eax\n"
		"adc $0, %eax\n" // only 0 is below 1
		"mov " STACK ", %rsp\n"
		".globl windows_gander_jump\n .type windows_gander_jump, @function\n"
		"windows_gander_jump: jmp *" PLACE);
}
