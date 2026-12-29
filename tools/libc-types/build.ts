/**
 * Makes the types of libc: `bun tools/libc-types/build.ts <file to write>`, with zig 0.17.
 *
 * It writes an empty body for each function of the headers and compiles that with debug information, so
 * gander reads the result as any other program with DWARF.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBodies, run } from "./bodies.ts";

const FLAGS = ["-target", "x86_64-linux-gnu.2.38", "-D_GNU_SOURCE", "-w"];
const output = process.argv[2]!;
const headers = join(import.meta.dir, "headers.h");
const folder = await mkdtemp(join(tmpdir(), "libc-types-"));
try {
  // The first name of each symbol counts: sched_yield, and not pthread_yield.
  const functions = [...new Map((await readBodies(headers, FLAGS)).functions.toReversed().map((each) => [each.symbol, each])).values()];
  const source = join(folder, "libc.c");
  await Bun.write(source, `#include "${headers}"\n#pragma clang diagnostic ignored "-Weverything"\n${functions.map((each) => each.write()).join("\n")}\n`);
  const object = join(folder, "libc.o");
  await run("zig", "cc", ...FLAGS, "-O0", "-g", "-fno-builtin", "-fno-sanitize=all", "-fno-asynchronous-unwind-tables", "-fvisibility=hidden", `-ffile-prefix-map=${folder}=/libc`, "-c", source, "-o", object);
  // Without the libraries that zig cc adds. What is left out is only the names of the bodies.
  await run("zig", "ld.lld", "-shared", "--discard-all", "--compress-debug-sections=zlib", object, "-o", output);
  console.log(`${functions.length} functions, ${Bun.file(output).size} bytes`);
} finally {
  await rm(folder, { recursive: true });
}
