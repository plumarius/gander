// build.sh builds it as GCC for Windows does, whose exceptions have the same tables as in Linux.
#define IMPORT extern "C" __declspec(dllimport)
#define EXPORT extern "C" __declspec(dllexport)

IMPORT int risky(int value);
IMPORT void finish(int value);

EXPORT int catches(int value) {
	try {
		return risky(value);
	} catch (...) {
		return 5;
	}
}

struct Guard {
	int value;
	~Guard() { finish(value); }
};
EXPORT int destroys(int value) {
	Guard guard{value};
	return risky(value) + 1;
}
