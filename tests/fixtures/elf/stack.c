// clang --target=x86_64-linux-gnu -g -O2 -fPIC -ffile-prefix-map=$PWD=/src -c stack.c -o stack.o && ld.lld -shared stack.o -o stack-clang.so
// docker run --rm --platform linux/amd64 -v $PWD:/src -w /src gcc:14 gcc -g -O2 -fPIC -shared -nostdlib stack.c -o stack-gcc.so
#define NI __attribute__((noinline))
volatile long sink;
struct pair { int first, second; };
NI int all(int a, int b, int c, int d, int e, int f, int g, long h) { sink = a; sink = b; sink = c; sink = d; sink = e; sink = f; sink = g; sink = h; return 1; }
// Clang takes `unused` away, so the ones after it are not in the usual places.
static NI int less(int a, int b, int c, int d, int e, int f, int unused, int h, int i) { sink = a; sink = b; sink = c; sink = d; sink = e; sink = f; sink = h; sink = i; return 1; }
int gives(struct pair *pair, int number) { return all(1, 2, 3, 4, 5, 6, number, pair->second) + less(number, 2, 3, 4, 5, 6, 77, 8, 9); }
// After each call, GCC takes the arguments away with `pop`. In one of the paths `number` is in the place that has `second` in the other.
int either(struct pair *pair, int number) {
  if (pair->first > 3) return all(7, 1, 0, 1, 7, 9, pair->second, 7) + 2;
  return all(8, 1, 0, pair->second, 5, 5, number, 0x3f) + 5;
}
