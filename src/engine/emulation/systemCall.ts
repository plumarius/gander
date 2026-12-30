import type { RegisterValues } from "../../debugger/index.ts";
import { hex } from "../../shared/index.ts";
import { systemCallName } from "../debugging/systemCalls.ts";
import type { OpenImage } from "../openImage.ts";
import { registerValue } from "../run/liveValues.ts";
import type { Emulation } from "./emulation.ts";
import { isInLibc } from "./layout.ts";

/** The system call that the registers ask for, with its first arguments. Each version of Windows has other numbers, so those have no names. Our libc makes the calls of Linux. */
export function systemCallOf({ image }: Pick<OpenImage, "image">, registers: RegisterValues): { name: string; values: readonly bigint[] | null } {
  if (image.platform.system === "windows" && !isInLibc(registerValue(registers, "rip"))) return { name: `the function ${hex(registerValue(registers, "rax"))}`, values: null };
  return { name: systemCallName(Number(registerValue(registers, "rax"))), values: ["rdi", "rsi", "rdx"].map((name) => registerValue(registers, name)) };
}

/** The file that a function needed when a system call stopped it, because nobody said if there is one. `call`: such as `open`. null: it stopped for something else. */
export async function findUnknownFile(open: OpenImage, { stop, target }: Emulation): Promise<{ path: string; call: string } | null> {
  const path = stop.kind === "systemCall" ? await target.emulator.unknownPath() : null;
  return path === null ? null : { path, call: systemCallOf(open, await target.registers()).name };
}
