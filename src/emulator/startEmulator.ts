import { existsSync } from "node:fs";
import { join } from "node:path";
import { buildEmulator, type Channel } from "../shared/index.ts";

const FOLDER = join(import.meta.dir, "icicle");
const PROGRAM = join(FOLDER, "target/release/gander-emulator");

/** Starts the program that emulates, which has no memory yet and speaks the protocol of GDB. */
export function startEmulator(program = Bun.env.GANDER_EMULATOR ?? PROGRAM): Channel | { problem: string } {
  if (!existsSync(program)) return { problem: `the emulator is not built. ${Bun.which("cargo") ? "" : "It needs Rust. "}Run: ${buildEmulator(FOLDER)}` };
  const process = Bun.spawn([program, join(FOLDER, "processors")], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  return {
    send(bytes) {
      process.stdin.write(bytes);
      process.stdin.flush();
    },
    async listen(onBytes, onEnd) {
      for await (const bytes of process.stdout) onBytes(bytes);
      onEnd();
    },
    close: () => process.kill(),
  };
}
