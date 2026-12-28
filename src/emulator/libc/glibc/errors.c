#include "glibc.h"
#include <netdb.h>
#include <signal.h>
#include <locale.h>
#include <regex.h>

static const struct { const char *name, *text; } ERRORS[] = {
	[0] = {"0", "Success"},
	[1] = {"EPERM", "Operation not permitted"},
	[2] = {"ENOENT", "No such file or directory"},
	[3] = {"ESRCH", "No such process"},
	[4] = {"EINTR", "Interrupted system call"},
	[5] = {"EIO", "Input/output error"},
	[6] = {"ENXIO", "No such device or address"},
	[7] = {"E2BIG", "Argument list too long"},
	[8] = {"ENOEXEC", "Exec format error"},
	[9] = {"EBADF", "Bad file descriptor"},
	[10] = {"ECHILD", "No child processes"},
	[11] = {"EAGAIN", "Resource temporarily unavailable"},
	[12] = {"ENOMEM", "Cannot allocate memory"},
	[13] = {"EACCES", "Permission denied"},
	[14] = {"EFAULT", "Bad address"},
	[15] = {"ENOTBLK", "Block device required"},
	[16] = {"EBUSY", "Device or resource busy"},
	[17] = {"EEXIST", "File exists"},
	[18] = {"EXDEV", "Invalid cross-device link"},
	[19] = {"ENODEV", "No such device"},
	[20] = {"ENOTDIR", "Not a directory"},
	[21] = {"EISDIR", "Is a directory"},
	[22] = {"EINVAL", "Invalid argument"},
	[23] = {"ENFILE", "Too many open files in system"},
	[24] = {"EMFILE", "Too many open files"},
	[25] = {"ENOTTY", "Inappropriate ioctl for device"},
	[26] = {"ETXTBSY", "Text file busy"},
	[27] = {"EFBIG", "File too large"},
	[28] = {"ENOSPC", "No space left on device"},
	[29] = {"ESPIPE", "Illegal seek"},
	[30] = {"EROFS", "Read-only file system"},
	[31] = {"EMLINK", "Too many links"},
	[32] = {"EPIPE", "Broken pipe"},
	[33] = {"EDOM", "Numerical argument out of domain"},
	[34] = {"ERANGE", "Numerical result out of range"},
	[35] = {"EDEADLK", "Resource deadlock avoided"},
	[36] = {"ENAMETOOLONG", "File name too long"},
	[37] = {"ENOLCK", "No locks available"},
	[38] = {"ENOSYS", "Function not implemented"},
	[39] = {"ENOTEMPTY", "Directory not empty"},
	[40] = {"ELOOP", "Too many levels of symbolic links"},
	[42] = {"ENOMSG", "No message of desired type"},
	[43] = {"EIDRM", "Identifier removed"},
	[44] = {"ECHRNG", "Channel number out of range"},
	[45] = {"EL2NSYNC", "Level 2 not synchronized"},
	[46] = {"EL3HLT", "Level 3 halted"},
	[47] = {"EL3RST", "Level 3 reset"},
	[48] = {"ELNRNG", "Link number out of range"},
	[49] = {"EUNATCH", "Protocol driver not attached"},
	[50] = {"ENOCSI", "No CSI structure available"},
	[51] = {"EL2HLT", "Level 2 halted"},
	[52] = {"EBADE", "Invalid exchange"},
	[53] = {"EBADR", "Invalid request descriptor"},
	[54] = {"EXFULL", "Exchange full"},
	[55] = {"ENOANO", "No anode"},
	[56] = {"EBADRQC", "Invalid request code"},
	[57] = {"EBADSLT", "Invalid slot"},
	[59] = {"EBFONT", "Bad font file format"},
	[60] = {"ENOSTR", "Device not a stream"},
	[61] = {"ENODATA", "No data available"},
	[62] = {"ETIME", "Timer expired"},
	[63] = {"ENOSR", "Out of streams resources"},
	[64] = {"ENONET", "Machine is not on the network"},
	[65] = {"ENOPKG", "Package not installed"},
	[66] = {"EREMOTE", "Object is remote"},
	[67] = {"ENOLINK", "Link has been severed"},
	[68] = {"EADV", "Advertise error"},
	[69] = {"ESRMNT", "Srmount error"},
	[70] = {"ECOMM", "Communication error on send"},
	[71] = {"EPROTO", "Protocol error"},
	[72] = {"EMULTIHOP", "Multihop attempted"},
	[73] = {"EDOTDOT", "RFS specific error"},
	[74] = {"EBADMSG", "Bad message"},
	[75] = {"EOVERFLOW", "Value too large for defined data type"},
	[76] = {"ENOTUNIQ", "Name not unique on network"},
	[77] = {"EBADFD", "File descriptor in bad state"},
	[78] = {"EREMCHG", "Remote address changed"},
	[79] = {"ELIBACC", "Can not access a needed shared library"},
	[80] = {"ELIBBAD", "Accessing a corrupted shared library"},
	[81] = {"ELIBSCN", ".lib section in a.out corrupted"},
	[82] = {"ELIBMAX", "Attempting to link in too many shared libraries"},
	[83] = {"ELIBEXEC", "Cannot exec a shared library directly"},
	[84] = {"EILSEQ", "Invalid or incomplete multibyte or wide character"},
	[85] = {"ERESTART", "Interrupted system call should be restarted"},
	[86] = {"ESTRPIPE", "Streams pipe error"},
	[87] = {"EUSERS", "Too many users"},
	[88] = {"ENOTSOCK", "Socket operation on non-socket"},
	[89] = {"EDESTADDRREQ", "Destination address required"},
	[90] = {"EMSGSIZE", "Message too long"},
	[91] = {"EPROTOTYPE", "Protocol wrong type for socket"},
	[92] = {"ENOPROTOOPT", "Protocol not available"},
	[93] = {"EPROTONOSUPPORT", "Protocol not supported"},
	[94] = {"ESOCKTNOSUPPORT", "Socket type not supported"},
	[95] = {"EOPNOTSUPP", "Operation not supported"},
	[96] = {"EPFNOSUPPORT", "Protocol family not supported"},
	[97] = {"EAFNOSUPPORT", "Address family not supported by protocol"},
	[98] = {"EADDRINUSE", "Address already in use"},
	[99] = {"EADDRNOTAVAIL", "Cannot assign requested address"},
	[100] = {"ENETDOWN", "Network is down"},
	[101] = {"ENETUNREACH", "Network is unreachable"},
	[102] = {"ENETRESET", "Network dropped connection on reset"},
	[103] = {"ECONNABORTED", "Software caused connection abort"},
	[104] = {"ECONNRESET", "Connection reset by peer"},
	[105] = {"ENOBUFS", "No buffer space available"},
	[106] = {"EISCONN", "Transport endpoint is already connected"},
	[107] = {"ENOTCONN", "Transport endpoint is not connected"},
	[108] = {"ESHUTDOWN", "Cannot send after transport endpoint shutdown"},
	[109] = {"ETOOMANYREFS", "Too many references: cannot splice"},
	[110] = {"ETIMEDOUT", "Connection timed out"},
	[111] = {"ECONNREFUSED", "Connection refused"},
	[112] = {"EHOSTDOWN", "Host is down"},
	[113] = {"EHOSTUNREACH", "No route to host"},
	[114] = {"EALREADY", "Operation already in progress"},
	[115] = {"EINPROGRESS", "Operation now in progress"},
	[116] = {"ESTALE", "Stale file handle"},
	[117] = {"EUCLEAN", "Structure needs cleaning"},
	[118] = {"ENOTNAM", "Not a XENIX named type file"},
	[119] = {"ENAVAIL", "No XENIX semaphores available"},
	[120] = {"EISNAM", "Is a named type file"},
	[121] = {"EREMOTEIO", "Remote I/O error"},
	[122] = {"EDQUOT", "Disk quota exceeded"},
	[123] = {"ENOMEDIUM", "No medium found"},
	[124] = {"EMEDIUMTYPE", "Wrong medium type"},
	[125] = {"ECANCELED", "Operation canceled"},
	[126] = {"ENOKEY", "Required key not available"},
	[127] = {"EKEYEXPIRED", "Key has expired"},
	[128] = {"EKEYREVOKED", "Key has been revoked"},
	[129] = {"EKEYREJECTED", "Key was rejected by service"},
	[130] = {"EOWNERDEAD", "Owner died"},
	[131] = {"ENOTRECOVERABLE", "State not recoverable"},
	[132] = {"ERFKILL", "Operation not possible due to RF-kill"},
	[133] = {"EHWPOISON", "Memory page has hardware error"},
};
static int is_known(int error) { return error >= 0 && error < (int)COUNT(ERRORS) && ERRORS[error].name; }
const char *glibc_strerrorname_np(int error) { return is_known(error) ? ERRORS[error].name : 0; }
const char *glibc_strerrordesc_np(int error) { return is_known(error) ? ERRORS[error].text : 0; }
char *glibc_strerror(int error) {
	static char unknown[40];
	if (is_known(error)) return (char *)ERRORS[error].text;
	snprintf(unknown, sizeof unknown, "Unknown error %d", error);
	return unknown;
}
char *glibc_strerror_l(int error, locale_t locale) { (void)locale; return glibc_strerror(error); }
/* The usual one gives the text back, and only writes it when it has to make it. */
char *glibc_strerror_r(int error, char *to, size_t size) {
	if (is_known(error)) return (char *)ERRORS[error].text;
	snprintf(to, size, "Unknown error %d", error);
	return to;
}
ALSO(glibc___strerror_r, glibc_strerror_r)
int glibc___xpg_strerror_r(int error, char *to, size_t size) {
	const char *text = glibc_strerror(error);
	if (size) snprintf(to, size, "%s", text);
	return !is_known(error) ? EINVAL : strlen(text) < size ? 0 : ERANGE;
}

static const struct { const char *text, *name; } SIGNALS[] = {
	[1] = {"Hangup", "HUP"},
	[2] = {"Interrupt", "INT"},
	[3] = {"Quit", "QUIT"},
	[4] = {"Illegal instruction", "ILL"},
	[5] = {"Trace/breakpoint trap", "TRAP"},
	[6] = {"Aborted", "ABRT"},
	[7] = {"Bus error", "BUS"},
	[8] = {"Floating point exception", "FPE"},
	[9] = {"Killed", "KILL"},
	[10] = {"User defined signal 1", "USR1"},
	[11] = {"Segmentation fault", "SEGV"},
	[12] = {"User defined signal 2", "USR2"},
	[13] = {"Broken pipe", "PIPE"},
	[14] = {"Alarm clock", "ALRM"},
	[15] = {"Terminated", "TERM"},
	[16] = {"Stack fault", "STKFLT"},
	[17] = {"Child exited", "CHLD"},
	[18] = {"Continued", "CONT"},
	[19] = {"Stopped (signal)", "STOP"},
	[20] = {"Stopped", "TSTP"},
	[21] = {"Stopped (tty input)", "TTIN"},
	[22] = {"Stopped (tty output)", "TTOU"},
	[23] = {"Urgent I/O condition", "URG"},
	[24] = {"CPU time limit exceeded", "XCPU"},
	[25] = {"File size limit exceeded", "XFSZ"},
	[26] = {"Virtual timer expired", "VTALRM"},
	[27] = {"Profiling timer expired", "PROF"},
	[28] = {"Window changed", "WINCH"},
	[29] = {"I/O possible", "POLL"},
	[30] = {"Power failure", "PWR"},
	[31] = {"Bad system call", "SYS"},
};
const char *glibc_sigdescr_np(int signal) { return signal >= 0 && signal < (int)COUNT(SIGNALS) ? SIGNALS[signal].text : 0; }
const char *glibc_sigabbrev_np(int signal) { return signal >= 0 && signal < (int)COUNT(SIGNALS) ? SIGNALS[signal].name : 0; }
char *glibc_strsignal(int signal) {
	static char made[40];
	const char *known = glibc_sigdescr_np(signal);
	if (known) return (char *)known;
	if (signal >= 34 && signal <= 64) snprintf(made, sizeof made, "Real-time signal %d", signal - 34);
	else snprintf(made, sizeof made, "Unknown signal %d", signal);
	return made;
}
void glibc_psignal(int signal, const char *text) { fprintf(stderr, "%s%s%s\n", text ? text : "", text && *text ? ": " : "", glibc_strsignal(signal)); }

const char *glibc_gai_strerror(int error) {
	switch (error) {
	case 0: return "Success";
	case -1: return "Bad value for ai_flags";
	case -2: return "Name or service not known";
	case -3: return "Temporary failure in name resolution";
	case -4: return "Non-recoverable failure in name resolution";
	case -5: return "No address associated with hostname";
	case -6: return "ai_family not supported";
	case -7: return "ai_socktype not supported";
	case -8: return "Servname not supported for ai_socktype";
	case -9: return "Address family for hostname not supported";
	case -10: return "Memory allocation failure";
	case -11: return "System error";
	case -12: return "Result too large for supplied buffer";
	case -100: return "Processing request in progress";
	case -101: return "Request canceled";
	case -102: return "Request not canceled";
	case -103: return "All requests done";
	case -104: return "Interrupted by a signal";
	case -105: return "Parameter string not correctly encoded";
	default: return "Unknown error";
	}
}
const char *glibc_hstrerror(int error) {
	static const char *const texts[] = {"Resolver Error 0 (no error)", "Unknown host", "Host name lookup failure", "Unknown server error", "No address associated with name"};
	return error < 0 ? "Resolver internal error" : error < (int)COUNT(texts) ? texts[error] : "Unknown resolver error";
}
void glibc_herror(const char *text) { fprintf(stderr, "%s%s%s\n", text ? text : "", text && *text ? ": " : "", glibc_hstrerror(h_errno)); }

size_t glibc_regerror(int error, const void *pattern, char *to, size_t size) {
	static const char *const texts[] = {
		"Success", "No match", "Invalid regular expression", "Invalid collation character", "Invalid character class name", "Trailing backslash", "Invalid back reference",
		"Unmatched [, [^, [:, [., or [=", "Unmatched ( or \\(", "Unmatched \\{", "Invalid content of \\{\\}", "Invalid range end", "Memory exhausted",
		"Invalid preceding regular expression", "Premature end of regular expression", "Regular expression too big", "Unmatched ) or \\)",
	};
	(void)pattern;
	return snprintf(to, size, "%s", texts[error]) + 1;
}
