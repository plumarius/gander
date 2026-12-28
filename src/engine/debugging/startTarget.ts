import { type Connected, connectToServer, type QemuProgram, startQemu, Target } from "../../debugger/index.ts";
import type { OpenImage } from "../openImage.ts";
import { type LoadedProgram, openFileIn } from "./loadedProgram.ts";
import { NORMAL_SIGNALS } from "./signals.ts";

interface StartedTarget { target: Target; connected: Connected; wasRunning: boolean; program: LoadedProgram }

/** Connects to a process, and checks that it is of the open file. `path`: the one of that file. `server`: `host:port`, a command that talks with gdbserver, or what QEMU has to run. */
export async function startTarget(open: OpenImage, path: string, server: string | QemuProgram, say: (text: string) => void): Promise<StartedTarget | { problem: string }> {
  if (open.image.platform.system !== "linux") return { problem: "gander can only run programs for Linux" };
  if (open.image.entry === null) return { problem: "only a program can run, and this file has no entry point" };
  const connected = await (typeof server === "string" ? connectToServer(server) : startQemu(server, say));
  if ("problem" in connected) return connected;
  const { channel, output } = connected;
  let target: Target;
  try {
    target = await Target.connect(channel);
  } catch {
    channel.close();
    return { problem: `there is no debugger there${output.text === "" ? "" : `: ${output.text.trim()}`}` };
  }
  const program = await openFileIn(target, open, path);
  const wasRunning = await target.wasRunning();
  if (!program) {
    if (wasRunning) await target.detach();
    else target.kill();
    channel.close();
    return { problem: "the process is of another file" };
  }
  await target.ignoreSignals(NORMAL_SIGNALS);
  return { target, connected, wasRunning, program };
}
