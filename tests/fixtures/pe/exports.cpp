// The exports have the names of Microsoft, which say the types, so this DLL needs no PDB.
#define EXPORT __declspec(dllexport) __declspec(noinline)
extern "C" int _fltused = 0;
EXPORT float half(float value, int add) { return value / 2 + add; }
// `long` is the type of the error codes of Windows.
EXPORT long check(int is_wrong) { return is_wrong ? (long)0x80070057 : -3; }
EXPORT long report(long code, long long wide) { return code + (long)wide; }
extern "C" EXPORT long all(int a, float b) { return check(a) + (long)half(b, 1) + report((long)0x80070057, -5) + report(-2, 7); }
struct Large { long long parts[4]; };
struct Maker {
  Maker *next;
  // Its result goes to a place that the caller gives, after the object.
  EXPORT Large make(const char *format, ...) { return {{format[0], (long long)next}}; }
  EXPORT Large other(int number) { return {{number, (long long)next}}; }
  __declspec(noinline) Large show(int number) { return next->make("%d", number); }
  // It has no name in the DLL, and gives that place to `other` without a use of its own.
  __declspec(noinline) Large relay(int number) { [[clang::musttail]] return other(number); }
};
extern "C" EXPORT long long start(Maker *maker) { return maker->relay(5).parts[1] + maker->show(6).parts[1]; }
