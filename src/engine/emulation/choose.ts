import { Target } from "../../debugger/index.ts";
import { startEmulator } from "../../emulator/index.ts";
import { type Address, address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";
import { integerBytes, integerOf } from "../run/integers.ts";
import { EmulatedFile } from "./emulatedFile.ts";
import { placeHooks } from "./hooks.ts";
import { RETURN, STACK_TOP } from "./layout.ts";
import { resolversOf } from "./linker.ts";
import { loadProgram } from "./loadProgram.ts";
import { loadLibc } from "./ownLibc.ts";

/** A function that chooses only looks at the processor. One that takes longer waits for something that is not here. */
const LONGEST = 1000;

const known = new WeakMap<OpenImage, Promise<ReadonlyMap<Address, Address>>>();

/**
 * What each function that chooses gives back, such as `memcpy` -> `__memcpy_sse2_unaligned`, with the addresses of the file.
 * The system calls them when the program starts. They run in an emulator of their own, so the one of the user starts clean.
 */
export function chooseFunctions(open: OpenImage, base: bigint): Promise<ReadonlyMap<Address, Address>> {
  let chosen = known.get(open);
  if (!chosen) known.set(open, (chosen = runResolvers([new EmulatedFile(open, "", base, null, new Map())], 0)));
  return chosen;
}

/** Runs again the ones that could not finish, now with the other files and with libc, because they asked them something. */
export async function chooseTheRest(files: readonly EmulatedFile[]): Promise<void> {
  for (const [i, file] of files.entries()) {
    if (resolversOf(file.open.image).difference(file.chosen).size > 0) file.chosen = await runResolvers(files, i);
  }
}

async function runResolvers(files: readonly EmulatedFile[], index: number): Promise<ReadonlyMap<Address, Address>> {
  const { open, base, chosen: before } = files[index]!;
  const chosen = new Map(before);
  const resolvers = resolversOf(open.image).difference(before);
  if (resolvers.size === 0) return chosen;
  const channel = startEmulator();
  if ("problem" in channel) return chosen; // the caller needs one too, and says it
  const target = await Target.connect(channel);
  try {
    const libc = files.length > 1 ? await loadLibc(files[0]!.open.image) : null;
    const imports = await loadProgram(files, target, libc);
    if (!imports) return chosen;
    if (libc) await placeHooks(files[0]!.open, target, { start: RETURN, files, imports, libc, results: new Map() });
    const top = address(STACK_TOP - 8n);
    for (const resolver of resolvers) {
      await target.write(top, integerBytes(RETURN));
      await target.setRegister("rsp", integerBytes(top));
      await target.setRegister("rip", integerBytes(resolver + base));
      const timer = setTimeout(() => target.interrupt(), LONGEST);
      const { reason } = await target.run().finally(() => clearTimeout(timer));
      if (reason.kind !== "badAccess" || reason.how !== "execute" || reason.address !== RETURN) continue;
      const found = address(BigInt.asUintN(64, integerOf((await target.registers()).get("rax")!) - base));
      if (open.memory.mappingOf(found)?.permissions.execute) chosen.set(resolver, found);
    }
    return chosen;
  } finally {
    target.close();
  }
}
