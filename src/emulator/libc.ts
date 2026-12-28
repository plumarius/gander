import { join } from "node:path";

/** The two libc that emulated programs use, which `libc/build.sh` makes. `glibc` has the functions of musl too, but gives the results of glibc. */
export type LibcKind = "musl" | "glibc";

export const readLibc = (kind: LibcKind): Promise<Uint8Array> => Bun.file(join(import.meta.dir, "libc", kind === "musl" ? "libc.so" : "libc-glibc.so")).bytes();
