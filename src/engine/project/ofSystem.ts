/** The libc of a system with its parts, and what loads a program. All of them have to come from the same system. A program can have its own `libutil.so`, without a number. */
const OF_LINUX = /^(ld(64|-[^/]*)?\.so(\.\d+)?|libc\.musl-.*|lib(c|m|dl)\.so(\.\d+)?|lib(mvec|pthread|rt|util|resolv|anl)\.so\.\d+)$/;
/** The same for Windows. Many of its libraries are only names that lead to others. A C library before `ucrtbase` has a number. */
const OF_WINDOWS = /^(ntdll|kernel32|kernelbase|ucrtbased?|msvcrt|msvcr\d+d?|(api|ext)-ms-.*|user32|win32u|gdi32(full)?|advapi32|sechost|rpcrt4|combase|ole32|oleaut32|shell32|shlwapi|ws2_32|crypt32|bcrypt(primitives)?)(\.dll)?$/i;

/** A library that only works in its own system, which starts it in a special way. */
export const isOfSystem = (name: string) => OF_LINUX.test(name) || OF_WINDOWS.test(name);
