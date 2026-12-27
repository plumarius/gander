import type { Target } from "../../debugger/index.ts";
import { withSourceNames } from "../../loaders/index.ts";
import { type Address, address } from "../../shared/index.ts";
import { integerOf } from "../run/integers.ts";
import { registerValue } from "../run/liveValues.ts";
import { HEAP, STACK_TOP, THREAD } from "./layout.ts";
import { readText } from "./programText.ts";

/** What the runtimes of C++ of GCC and of LLVM write in the header of their exceptions, `GNUCC++` and `CLNGC++`, as a number in memory. */
const CLASSES = new Set([0x474e5543_432b2b00n, 0x434c4e47_432b2b00n]);
/** From that header to the address of the `type_info`, and to the object. */
const TYPE = -80n, OBJECT = 32n;
/** From the start of a `type_info` to its name, and to the one of its base class. */
const NAME = 8n, BASE = 16n;
/** The classes that keep what `what()` gives as an address at 8. */
const WITH_MESSAGE = new Set(["St11logic_error", "St13runtime_error"]);
const MAX_NAME = 1000, MAX_MESSAGE = 200, MAX_BASES = 8, MAX_STACK = 0x4000;
const WORD = 8;

/** The type of the exception that looks for its `catch`, and its message, as in `std::runtime_error "bad header"`. null: it is not of C++. */
export async function thrownText(target: Target): Promise<string | null> {
  const word = async (at: bigint) => {
    const bytes = await target.read(address(BigInt.asUintN(64, at)), WORD);
    return bytes && integerOf(bytes);
  };
  const header = await findHeader(target, word);
  const type = header && (await word(header + TYPE));
  if (!type) return null;
  const nameOf = async (type: bigint) => {
    const at = await word(type + NAME);
    return at === null ? null : ((await readText(target, at, MAX_NAME))?.replace(/^\*/, "") ?? null);
  };
  const name = await nameOf(type);
  if (name === null) return null;
  const shown = withSourceNames([{ name: `_ZTS${name}` }])[0]!.sourceName.replace(/^typeinfo name for /, "");
  let of: bigint | null = type;
  for (let i = 0; of && i < MAX_BASES; i++) {
    if (WITH_MESSAGE.has((await nameOf(of)) ?? "")) {
      const at = await word(header + OBJECT + BigInt(WORD));
      const message = at && (await readText(target, at, MAX_MESSAGE));
      return message ? `${shown} ${JSON.stringify(message)}` : shown;
    }
    of = await word(of + BASE);
  }
  return shown;
}

/** The functions that look for the `catch` have its address in the stack. */
async function findHeader(target: Target, word: (at: bigint) => Promise<bigint | null>): Promise<bigint | null> {
  const top = registerValue(await target.registers(), "rsp");
  const stack = await target.read(top as Address, Math.max(0, Math.min(MAX_STACK, Number(STACK_TOP - top))));
  if (!stack) return null;
  const seen = new Set<bigint>();
  for (let i = 0; i + WORD <= stack.length; i += WORD) {
    const value = integerOf(stack.subarray(i, i + WORD));
    if (value < HEAP || value >= THREAD || seen.has(value)) continue;
    seen.add(value);
    if (CLASSES.has((await word(value)) ?? 0n)) return value;
  }
  return null;
}
