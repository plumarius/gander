import type { Target } from "../../debugger/index.ts";
import { type Address, address } from "../../shared/index.ts";
import { integerBytes, integerOf } from "../run/integers.ts";
import { registerValue } from "../run/liveValues.ts";

/** Which version of a function the process uses, such as the fast `memcpy` for its processor. It runs the resolver in the process, as the loader does, and then leaves the process as it was. The process is at its first instruction, after the loader. null: the target cannot change registers, or the resolver did not return. */
export async function askResolver(target: Target, resolver: Address): Promise<Address | null> {
  const before = await target.registers();
  const back = address(registerValue(before, "rip"));
  const top = address(registerValue(before, "rsp") - 8n);
  if (!(await target.write(top, integerBytes(back)))) return null;
  const isReady = (await target.setRegister("rsp", integerBytes(top))) && (await target.setRegister("rip", integerBytes(resolver)));
  if (isReady) {
    await target.setBreakpoint(back, true);
    await target.run();
    await target.setBreakpoint(back, false);
  }
  const after = await target.registers();
  for (const [name, value] of before) if (value.length > 0 && !Buffer.from(value).equals(after.get(name)!)) await target.setRegister(name, value);
  return isReady && registerValue(after, "rip") === back ? address(integerOf(after.get("rax")!)) : null;
}
