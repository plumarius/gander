import type { RegisterValues } from "../../debugger/index.ts";
import { hex } from "../../shared/index.ts";
import { systemCallName } from "../debugging/systemCalls.ts";
import type { OpenImage } from "../openImage.ts";
import { registerValue } from "../run/liveValues.ts";
import { isInLibc } from "./layout.ts";

/** The system call that the registers ask for, with its first arguments. Each version of Windows has other numbers, so those have no names. Our libc makes the calls of Linux. */
export function systemCallOf({ image }: Pick<OpenImage, "image">, registers: RegisterValues): { name: string; values: readonly bigint[] | null } {
  if (image.platform.system === "windows" && !isInLibc(registerValue(registers, "rip"))) return { name: `the function ${hex(registerValue(registers, "rax"))}`, values: null };
  return { name: systemCallName(Number(registerValue(registers, "rax"))), values: ["rdi", "rsi", "rdx"].map((name) => registerValue(registers, name)) };
}
