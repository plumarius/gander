import type { Stack } from "./crashLog.ts";
import type { Frame } from "./frame.ts";

/** What `dmesg` and the journal write before each line. */
const PREFIX = /^(?:.*? kernel: )?(?:<\d+>)?(?:\[ *\d+\.\d+\])?(?:\[ *[CT]\d+\])? */;
/** `put+0x3/0x10 [crash_mod 5c0f...]`, with the address before it in Linux before 4.10. A question mark: the address was on the stack, and nobody knows if it is a call. */
const PLACE = /^(\? )?(?:\[<([0-9a-f]+)>\] +)?(\? )?([^\s+]+)\+0x([0-9a-f]+)\/0x[0-9a-f]+(?: \[([\w-]+)(?: ([0-9a-f]{40}))?[^\]]*\])?$/;
/** Where it stopped: `RIP: 0010:put+0x3/0x10 [crash_mod]`, or `RIP: 0010:[<ffffffffa0000003>]  [<ffffffffa0000003>] put+0x3/0x10 [crash_mod]`. */
const STOPPED = /^R?IP(?:: (?:0010:)?| {2,})(?:\[<[0-9a-f]+>\] +(?=\[))?(.*?)(?: +RSP.*)?$/;
/** The part of the kernel that called the next ones, such as `<TASK>` and `<IRQ>`. */
const MARK = /^(?:<+\/?[A-Z#]+[\d>]*>+ *)+/;
const ABOUT = /^(?:BUG|WARNING|INFO|UBSAN|Oops|kernel BUG|general protection|divide error|invalid opcode|stack segment|double fault|Unable to handle|(?:Allocated|Freed) by|Kernel panic)/;

/** An address of the stack that is not in any function. */
const NO_PLACE = /^(?:\? )?(?:\[<[0-9a-f]+>\] +)?(?:\? )?0x[0-9a-f]+$/;

interface Place { frame: Frame; isSure: boolean }

/** Reads the calls that Linux writes when the kernel itself fails. The first one is where it stopped, and the others are of `Call Trace`. */
export function readKernelLog(lines: readonly string[]): Stack[] {
  const stacks: Stack[] = [];
  let title: string[] = [];
  let stopped: Frame | null = null;
  let last: Frame | null = null; // the kernel writes again where it stopped, after the calls
  let calls: Place[] = [];
  const finish = () => {
    if (!stopped && calls.length === 0) return;
    const sure = calls.filter(({ isSure }) => isSure);
    const callers = (sure.length > 0 ? sure : calls).map(({ frame }) => frame);
    if (stopped && callers[0] && isSame(callers[0], stopped)) callers.shift();
    if (sure.length === 0 && calls.length > 0) title.push("the kernel is not sure of these calls");
    stacks.push({ title: title.join("; "), frames: [...(stopped ? [stopped] : []), ...callers] });
    title = [];
    stopped = null;
    calls = [];
  };
  for (const text of lines) {
    const line = text.replace(PREFIX, "").replace(MARK, "").trim();
    const place = parsePlace(line);
    if (place) {
      calls.push(place);
      continue;
    }
    if (line === "" || NO_PLACE.test(line)) continue;
    if (calls.length > 0) finish();
    const [, where] = STOPPED.exec(line) ?? [];
    const at = where === undefined ? null : parsePlace(where);
    if (at) {
      const frame = { ...at.frame, isExact: true };
      if (!last || !isSame(last, frame)) {
        finish();
        stopped = last = frame;
      }
    } else if (ABOUT.test(line)) title.push(line);
  }
  finish();
  return stacks;
}

function parsePlace(line: string): Place | null {
  const [, before, pc, after, name, offset, module, buildId = null] = PLACE.exec(line) ?? [];
  if (name === undefined) return null;
  return {
    isSure: before === undefined && after === undefined,
    frame: {
      index: null, pc: pc === undefined ? null : BigInt(`0x${pc}`), isExact: false, name, nameOffset: BigInt(`0x${offset}`),
      module: { path: module === undefined ? "vmlinux" : `${module}.ko`, offset: null, buildId }, source: null,
    },
  };
}

const isSame = (a: Frame, b: Frame) => a.name === b.name && a.nameOffset === b.nameOffset;
