// Two versions of a library that writes its version in its errors, as SQLite does.
//   mk() { clang --target=x86_64-linux-gnu -O1 -fPIC -fno-stack-protector -fno-asynchronous-unwind-tables -c $2 -o version-text.o version-text.c && ld.lld -shared -s -o $1 version-text.o; rm version-text.o; }
//   mk version-text-old.so; mk version-text-new.so -DNEW
#ifdef NEW
#define PICK(before, after) after
#else
#define PICK(before, after) before
#endif
#define PUBLIC __attribute__((visibility("default")))
#define VERSION PICK("version 3.46.0", "version 3.46.1")

int report(int, const char *, int, const char *);
void ext(int);

// Only the version is another one, and the line of the source that goes to the same call.
PUBLIC void version_only(int a) { ext(a); report(a, "failed", 1, VERSION); }
PUBLIC int with_line(int a) { return a > 3 ? report(a, "misuse", PICK(1200, 1207), VERSION) : a * 3; }
PUBLIC int two_lines(int a) {
  int found = a == 5 ? report(1, "first", PICK(1300, 1307), VERSION) : a == 6 ? report(2, "second", PICK(1310, 1317), VERSION) : 0;
  ext(found);
  return found + a;
}

// The number goes to another call, so it can be a fix.
PUBLIC void other_call(int a) { ext(PICK(100, 200)); report(a, "size", 2, VERSION); }
// The version, and another comparison.
PUBLIC void compares(int a) { if (a > PICK(40, 50)) report(a, "large", 3, VERSION); }
// Another text, in two functions only.
PUBLIC void hello(int a) { report(a, PICK("hello", "good morning"), 4, "x"); }
PUBLIC void hello_twice(int a) { ext(a + 1); report(a, PICK("hello", "good morning"), 5, "x"); }
// The version, and a variable in another place of the stack.
PUBLIC __attribute__((naked)) void moves_variable(void) {
  __asm__("sub $0x28, %%rsp\n movl $7, " PICK("0x8", "0x10") "(%%rsp)\n lea " PICK("0x8", "0x10") "(%%rsp), %%rdi\n lea %0, %%rcx\n call report@PLT\n add $0x28, %%rsp\n ret" :: "m"(*VERSION));
}
