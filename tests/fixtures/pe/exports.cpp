// The exports have the names of Microsoft, which say the types, so this DLL needs no PDB.
#define EXPORT __declspec(dllexport) __declspec(noinline)
extern "C" int _fltused = 0;
EXPORT float half(float value, int add) { return value / 2 + add; }
// `long` is the type of the error codes of Windows.
EXPORT long check(int is_wrong) { return is_wrong ? (long)0x80070057 : -3; }
EXPORT long report(long code, long long wide) { return code + (long)wide; }
extern "C" EXPORT long all(int a, float b) { return check(a) + (long)half(b, 1) + report((long)0x80070057, -5) + report(-2, 7); }
