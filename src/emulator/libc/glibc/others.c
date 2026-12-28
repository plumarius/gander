/* What has no other place. */
#include "glibc.h"
#include <arpa/inet.h>
#include <ctype.h>
#include <fenv.h>
#include <iconv.h>
#include <libgen.h>
#include <libintl.h>
#include <netdb.h>
#include <netinet/ether.h>
#include <signal.h>
#include <sys/auxv.h>
#include <unistd.h>
#undef basename

const char *gander_notes[4];
void gander_note(const char *text) {
	for (size_t i = 0; i < COUNT(gander_notes); i++) {
		if (gander_notes[i] == text) return;
		if (!gander_notes[i]) { gander_notes[i] = text; return; }
	}
}

char *glibc_basename(const char *path) { char *last = strrchr(path, '/'); return last ? last + 1 : (char *)path; }
/* Two slashes at the start can be another place than one. */
REAL(dirname)
char *glibc_dirname(char *path) { return path && !strcmp(path, "//") ? path : path && path[0] == '/' && path[1] == '/' && path[2] && !strchr(path + 2, '/') ? (path[2] = 0, path) : __real_dirname(path); }

REAL(strcasestr)
char *glibc_strcasestr(const char *text, const char *wanted) { return *wanted ? __real_strcasestr(text, wanted) : (char *)text; }

const char *gnu_get_libc_version(void) { return "2.41"; }
const char *gnu_get_libc_release(void) { return "stable"; }
unsigned long glibc___getauxval(unsigned long kind) { return getauxval(kind); }

/* The program asks for limits, and these are the ones of a usual Linux. */
REAL(sysconf)
long glibc_sysconf(int name) {
	switch (name) {
	case _SC_ARG_MAX: return 2097152;
	case _SC_NGROUPS_MAX: return 65536;
	case _SC_HOST_NAME_MAX: return 64;
	case _SC_GETPW_R_SIZE_MAX: case _SC_GETGR_R_SIZE_MAX: case _SC_THREAD_KEYS_MAX: return 1024;
	case _SC_THREAD_STACK_MIN: return 16384;
	case _SC_LINE_MAX: return 2048;
	case 119: /* _SC_NL_ARGMAX */ return 4096;
	case _SC_RE_DUP_MAX: return 32767;
	case _SC_TTY_NAME_MAX: return 32;
	case _SC_SYMLOOP_MAX: return -1;
	case _SC_ATEXIT_MAX: return INT_MAX;
	case _SC_STREAM_MAX: return 16;
	case _SC_TZNAME_MAX: return -1;
	case _SC_THREADS: case _SC_MONOTONIC_CLOCK: case _SC_VERSION: case _SC_2_VERSION: return 200809;
	default: return __real_sysconf(name);
	}
}

/* An address can have a space after it. */
REAL(inet_aton)
int glibc_inet_aton(const char *text, struct in_addr *to) {
	char address[64];
	size_t size = strcspn(text, " \t\n\v\f\r");
	if (!text[size] || size >= sizeof address) return __real_inet_aton(text, to);
	memcpy(address, text, size);
	address[size] = 0;
	return __real_inet_aton(address, to);
}
in_addr_t glibc_inet_addr(const char *text) { struct in_addr found; return glibc_inet_aton(text, &found) ? found.s_addr : INADDR_NONE; }
/* Each part is one byte. */
in_addr_t glibc_inet_network(const char *text) {
	uint32_t all = 0;
	int parts = 0;
	do {
		uint32_t value = 0, base = 10, digits = 0;
		if (*text == '0') { digits = 1; base = 8; text++; }
		if (*text == 'x' || *text == 'X') { digits = 0; base = 16; text++; }
		for (; isxdigit(*text); text++, digits = 1) {
			uint32_t digit = isdigit(*text) ? *text - '0' : (*text | 32) - 'a' + 10;
			if (digit >= base) break;
			value = value * base + digit;
		}
		if (!digits || value > 255 || ++parts > 4) return INADDR_NONE;
		all = all << 8 | value;
	} while (*text == '.' && *++text);
	while (isspace(*text)) text++;
	return *text ? INADDR_NONE : all;
}
/* `::1.2.3.4` has the address of IPv4 in it. */
REAL(inet_ntop)
const char *glibc_inet_ntop(int family, const void *from, char *to, socklen_t size) {
	const unsigned char *bytes = from;
	static const unsigned char zeros[12];
	if (family != AF_INET6 || memcmp(bytes, zeros, 12) || (!bytes[12] && !bytes[13])) return __real_inet_ntop(family, from, to, size);
	char text[30];
	int length = snprintf(text, sizeof text, "::%d.%d.%d.%d", bytes[12], bytes[13], bytes[14], bytes[15]);
	if ((socklen_t)length < size) return strcpy(to, text);
	errno = ENOSPC;
	return 0;
}
char *glibc_ether_ntoa_r(const struct ether_addr *from, char *to) {
	const unsigned char *bytes = from->ether_addr_octet;
	sprintf(to, "%x:%x:%x:%x:%x:%x", bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
	return to;
}
char *glibc_ether_ntoa(const struct ether_addr *from) { static char text[18]; return glibc_ether_ntoa_r(from, text); }

REAL(textdomain)
char *glibc_textdomain(const char *name) { return __real_textdomain(name && !*name ? "messages" : name); }
REAL(bindtextdomain)
char *glibc_bindtextdomain(const char *name, const char *folder) {
	char *found = __real_bindtextdomain(name, folder);
	return found || folder || !name || !*name ? found : "/usr/share/locale";
}

REAL(bind_textdomain_codeset)
char *glibc_bind_textdomain_codeset(const char *name, const char *set) { __real_bind_textdomain_codeset(name, set); return (char *)set; }

/* The memory of a line starts with 120 bytes. */
REAL(getdelim)
ssize_t glibc_getdelim(char **line, size_t *size, int end, FILE *file) {
	if (line && size && (!*line || !*size)) {
		char *start = realloc(*line, 120);
		if (!start) return -1;
		*line = start;
		*size = 120;
	}
	return __real_getdelim(line, size, end, file);
}
ALSO(glibc___getdelim, glibc_getdelim)
ssize_t glibc_getline(char **line, size_t *size, FILE *file) { return glibc_getdelim(line, size, '\n', file); }

/* musl writes UTF-16 without its mark, and does not know what comes after "//". */
REAL(iconv_open)
iconv_t glibc_iconv_open(const char *to, const char *from) {
	static const char *const marked[] = {"UTF-16", "UTF16", "UTF-32", "UTF32", "UCS-2", "UCS2"};
	if (strstr(to, "//")) gander_note("iconv_open: glibc also knows what comes after // in the name of a set of letters");
	for (size_t i = 0; i < COUNT(marked); i++) {
		if (!strcasecmp(to, marked[i]) || !strcasecmp(from, marked[i])) gander_note("iconv: UTF-16 and UTF-32 without LE or BE have another order of bytes in glibc");
	}
	return __real_iconv_open(to, from);
}

/* glibc keeps only the signals 32 and 33 for itself, and musl also 34. */
int glibc_sigfillset(sigset_t *set) { *(unsigned long *)set = 0xfffffffe7fffffff; return 0; }
static int change_set(sigset_t *set, int signal, int is_added) {
	unsigned long *bits = (unsigned long *)set, bit = 1ul << ((signal - 1) & 63);
	if (signal < 1 || signal > 64 || signal == 32 || signal == 33) { errno = EINVAL; return -1; }
	*bits = is_added ? *bits | bit : *bits & ~bit;
	return 0;
}
int glibc_sigaddset(sigset_t *set, int signal) { return change_set(set, signal, 1); }
int glibc_sigdelset(sigset_t *set, int signal) { return change_set(set, signal, 0); }
int glibc___libc_current_sigrtmin(void) { return 34; }

REAL(fesetround)
int glibc_fesetround(int mode) {
	if (mode) gander_note("fesetround: the emulator always rounds to the nearest number");
	return __real_fesetround(mode);
}
