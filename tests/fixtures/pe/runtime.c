/* build.sh builds runtime/vcruntime140.dll from it, which jumps.dll finds only when the user gives its folder. Its functions cannot work without a system, as the real ones. */
int __intrinsic_setjmp(void *buffer, void *frame) { __builtin_trap(); }
void longjmp(void *buffer, int value) { __builtin_trap(); }
