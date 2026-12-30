/*
 * What the files with the functions of Windows share.
 */
#define _GNU_SOURCE
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define FUNCTION(type, name) __attribute__((ms_abi)) type windows_##name
/* The program can use it with another name too. */
#define ALSO(other, name) extern __typeof(windows_##name) windows_##other __attribute__((alias("windows_" #name)));
/* The emulator does these itself, as for a program of Linux, so they stop at the exact byte that is wrong. */
#define SIMULATED(name) extern __typeof(name) simulated_##name __asm__("gander_" #name);
SIMULATED(memcpy) SIMULATED(memset) SIMULATED(memcmp) SIMULATED(memchr) SIMULATED(strlen) SIMULATED(strnlen) SIMULATED(strcmp) SIMULATED(strncmp)
SIMULATED(strcpy) SIMULATED(strncpy) SIMULATED(strcat) SIMULATED(strncat) SIMULATED(strchr) SIMULATED(strrchr) SIMULATED(strdup)

/* A letter of UTF-16, and `long`, which has 4 bytes. */
typedef uint16_t wide;
typedef int32_t small;

/* The errors of the system that `GetLastError` gives. */
enum {
	BAD_HANDLE = 6, NO_PLACE = 8, BAD_LENGTH = 24, BAD_PARAMETER = 87, NO_ROOM = 122, NO_MODULE = 126, NO_FUNCTION = 127, NO_VARIABLE = 203, BAD_ADDRESS = 487, NO_POINTER = 998,
	BAD_FLAGS = 1004, BAD_LETTERS = 1113,
};
#define LAST_ERROR (*(uint32_t __seg_gs *)0x68)
static inline void *failed(uint32_t error) { return LAST_ERROR = error, (void *)0; }
/* Stops the program at its call to the function of here that uses this, because gander does not know the answer. */
extern void *gander_unknown(void);

/* The libraries of the program. One that is not here has an address too, with nothing there. */
enum { IS_HERE, IS_LOADED, CAN_LOAD };
struct file { size_t state; char *start; const char *name; };
extern struct { struct file *all; size_t count; } gander_files;
/* Where the image starts that has an address. 0: none has it. */
char *gander_image_with(const void *at);
/* The one that starts at an address. 0: none does. */
struct file *gander_file_at(const void *start);
/* Where the view of a mapping starts that has an address. 0: none has it. */
char *gander_view_with(const void *at, uint32_t *access);
FUNCTION(size_t, wcslen)(const wide *text);
enum { UTF8 = 65001 };
FUNCTION(int, MultiByteToWideChar)(uint32_t page, uint32_t flags, const uint8_t *from, int size, wide *to, int room);
FUNCTION(int, WideCharToMultiByte)(uint32_t page, uint32_t flags, const wide *from, int size, char *to, int room, const char *other, int *used_other);
enum { LONGEST_NAME = 260 };
