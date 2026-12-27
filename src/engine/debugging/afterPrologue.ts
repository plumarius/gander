import { type Address, address } from "../../shared/index.ts";
import { maskOf, SYSTEM_V } from "../code/callRegisters.ts";
import type { OpenImage } from "../openImage.ts";
import { isAlwaysOnStack } from "../run/callVariables.ts";

const RBP = 5;
/** The registers with the arguments of a call, with one bit for each. */
const ARGUMENTS = maskOf(SYSTEM_V.arguments);

/**
 * Where a function has its arguments in the place that the debug information says. Without optimization the first
 * instructions write them on the stack, and before that the place has old bytes. gdb stops there for `break function` too.
 */
export function afterPrologue(open: OpenImage, start: Address): Address {
  const { debug, debugFunctions } = open;
  const found = debugFunctions.get(start);
  if (!found?.parameters.some(isAlwaysOnStack)) return start;
  const next = debug.lines.nextAfter(start);
  // The table says nothing about a function that is on one line of the source, such as the small ones of C++.
  return next !== null && next < start + found.ranges[0]!.size && !isOnOneLine(open, start, next) ? next : afterArguments(open, start);
}

/** The next line can also come after a jump, and then it is not the first one with code of the body. */
function isOnOneLine({ code }: OpenImage, start: Address, next: Address): boolean {
  const last = code.block(code.positionOf(start)!).at(-1)!;
  return next > code.addressOf(last.offset);
}

/** The place after the last instruction of the first block that keeps an argument in the frame. */
function afterArguments({ code }: OpenImage, start: Address): Address {
  let end = start;
  let changed = 0; // a register with another value is not an argument any more
  let isFirst = true; // the compiler keeps the arguments in xmm registers before it does anything else
  for (const { offset, size, operation, access, writes, writesMemory } of code.block(code.positionOf(start)!)) {
    const isArgument = operation.kind === "store" && operation.from !== null && (ARGUMENTS >> operation.from & 1) === 1 && (changed >> operation.from & 1) === 0;
    if (writesMemory && access?.base === RBP && (isArgument || (isFirst && operation.kind === "other"))) end = address(code.addressOf(offset) + BigInt(size));
    else if (access !== null) isFirst = false;
    changed |= writes;
  }
  return end;
}
