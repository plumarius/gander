/** The libc of a system with its parts, and what loads a program. All of them have to come from the same system. A program can have its own `libutil.so`, without a number. */
export const OF_SYSTEM = /^(ld(64|-[^/]*)?\.so(\.\d+)?|libc\.musl-.*|lib(c|m|dl)\.so(\.\d+)?|lib(mvec|pthread|rt|util|resolv|anl)\.so\.\d+)$/;
