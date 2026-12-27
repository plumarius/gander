import type { CallRegisters } from "../code/callRegisters.ts";
import type { CodeShape } from "./codeShape.ts";
import type { Instruction } from "./pairLines.ts";

const GROUPS = [["rax", "eax", "ax", "al", "ah"], ["rcx", "ecx", "cx", "cl", "ch"], ["rdx", "edx", "dx", "dl", "dh"], ["rbx", "ebx", "bx", "bl", "bh"], ["rbp", "ebp", "bp", "bpl"], ["rsi", "esi", "si", "sil"], ["rdi", "edi", "di", "dil"], ...Array.from({ length: 8 }, (_, i) => [`r${i + 8}`, `r${i + 8}d`, `r${i + 8}w`, `r${i + 8}b`])];
/** Each name with its register and its size. rsp is not here: no other one takes its place. */
const NAMES = new Map(GROUPS.flatMap(([whole, ...parts]) => [whole!, ...parts].map((name, size) => [name, { whole: whole!, size: name.endsWith("h") ? "h" : String(size) }] as const)));
const NAME = new RegExp(`\\b(?:${[...NAMES.keys()].join("|")})\\b`, "g");

/** These only write their first operand, and do not read it before. With 8 or 16 bits, the rest of the register stays. */
const ONLY_WRITES = /^(?:mov|movabs|movzx|movsx|movsxd|lea|pop|set[a-z]+)$/;
const ORDER = ["rax", "rcx", "rdx", "rbx", "rsp", "rbp", "rsi", "rdi", ...Array.from({ length: 8 }, (_, i) => `r${i + 8}`)];

/** The line without which registers it uses, only with their sizes. */
export const textWithoutRegisters = (text: string) => text.replace(NAME, (name) => `<${NAMES.get(name)!.size}>`);

/** What one line does with the registers of both versions. `reads`: pairs of an old register and the new one at the same place. `losesBefore`: what the new lines just before it write. */
interface Step { reads: readonly (readonly [old: string, now: string])[]; made: readonly [old: string, now: string] | null; loses: readonly string[]; losesNow: readonly string[]; losesBefore: readonly string[]; isAlike: boolean; isSame: boolean }
/** No old value has more lines that use it, or gander does not say that it is the same. */
const MAX_LINES = 4000;

/**
 * Finds the lines that only use another register, because the compiler chose another one for the same value.
 * So `cmp eax, r12d` -> `cmp eax, r13d` is the same only when r13 gets its value where r12 did, in all the paths to it. Otherwise it compares with something else.
 * And a line that puts a value in another register is the same only when all the lines that use the value took the new register too.
 */
export function renamedLines(places: Int32Array, before: readonly Instruction[], after: readonly Instruction[], one: CodeShape, other: CodeShape, isAlike: (index: number) => boolean, calls: CallRegisters): Set<number> {
  const passed = new Set([...calls.arguments, 0].map((register) => ORDER[register]!));
  const steps = stepsOf(places, before, after, one, other, isAlike);
  const next = before.map((row, index) => [...(one.jumps.get(index) ?? []).filter((to) => to >= 0), ...(ENDS.test(row.text.mnemonic) || index + 1 === before.length ? [] : [index + 1])]);
  const states = valuesAt(steps, next);
  const found = new Set<number>();
  steps.forEach(({ reads, made, losesBefore, isAlike, isSame }, index) => {
    if (!isAlike || isSame || !reads.every(([old, now]) => states[index]?.get(old) === now && !losesBefore.includes(now))) return;
    if (made === null || made[0] === made[1] || isFollowed(passed, steps, next, before, index, made)) found.add(index);
  });
  return found;
}

function stepsOf(places: Int32Array, before: readonly Instruction[], after: readonly Instruction[], one: CodeShape, other: CodeShape, isAlike: (index: number) => boolean): Step[] {
  const taken = new Set(places);
  return before.map((row, index) => {
    const place = places[index]!;
    const loses = namesOf(one.writes[index]!);
    if (place < 0) return { reads: [], made: null, loses, losesNow: [], losesBefore: [], isAlike: false, isSame: false };
    const losesNow = namesOf(other.writes[place]!);
    const losesBefore = new Set<string>();
    for (let i = place - 1; i >= 0 && !taken.has(i); i--) for (const register of namesOf(other.writes[i]!)) losesBefore.add(register);
    const [olds, news] = [registersOf(row), registersOf(after[place]!)];
    const pairs = olds.flatMap((old, i) => (news[i] === undefined ? [] : [[old, news[i]] as const]));
    const isOnlyWritten = ONLY_WRITES.test(row.text.mnemonic) && isWhole(row);
    const [first] = pairs;
    const made = first && loses.includes(first[0]) && losesNow.includes(first[1]) ? first : null;
    return { reads: isOnlyWritten ? pairs.slice(1) : pairs, made, loses, losesNow, losesBefore: [...losesBefore], isAlike: isAlike(index), isSame: one.hashes[index] === other.hashes[place] };
  });
}

/** Which new register has the value of each old one before each line. One that is not there has none, or not the same one in all the paths. */
function valuesAt(steps: readonly Step[], next: readonly (readonly number[])[]): (Map<string, string> | undefined)[] {
  const states: (Map<string, string> | undefined)[] = [new Map(ORDER.map((register) => [register, register]))];
  const waiting = steps.length > 0 ? [0] : []; // what gander took for a function can have no instruction
  for (let index = waiting.pop(); index !== undefined; index = waiting.pop()) {
    const state = new Map(states[index]);
    const { reads, made, loses, losesNow, losesBefore } = steps[index]!;
    const isMade = made !== null && (!reads.includes(made) || (state.get(made[0]) === made[1] && !losesBefore.includes(made[1]))); // the new value can have a part of the old one
    for (const register of loses) state.delete(register);
    for (const [old, now] of state) if (losesNow.includes(now) || losesBefore.includes(now)) state.delete(old);
    for (const register of loses) if (losesNow.includes(register)) state.set(register, register); // such as the result of a call
    if (isMade) state.set(...made);
    for (const to of next[index]!) {
      const known = states[to];
      if (!known) states[to] = new Map(state);
      else {
        const { size } = known;
        for (const [old, now] of known) if (state.get(old) !== now) known.delete(old);
        if (known.size === size) continue;
      }
      waiting.push(to);
    }
  }
  return states;
}

/** All the lines that use the value which the line `from` made use it from the new register. */
/** `passed`: a call and the end of the function use these, and the text of the instruction does not say it. */
function isFollowed(passed: ReadonlySet<string>, steps: readonly Step[], next: readonly (readonly number[])[], before: readonly Instruction[], from: number, [old, now]: readonly [string, string]): boolean {
  const seen = new Set<string>();
  const waiting = next[from]!.map((index) => ({ index, isLost: false }));
  for (let at = waiting.pop(); at !== undefined; at = waiting.pop()) {
    const { index } = at;
    const key = `${index} ${at.isLost}`;
    if (seen.has(key)) continue;
    if (seen.size > MAX_LINES) return false;
    seen.add(key);
    const { reads, loses, losesNow, losesBefore } = steps[index]!;
    const wasLost = at.isLost || losesBefore.includes(now); // the new version puts something else there
    if (reads.some(([a, b]) => (wasLost ? a === old : (a === old) !== (b === now)))) return false;
    if (readsHidden(before[index]!) && !(LAST.test(old) && LAST.test(now))) return false;
    if ((passed.has(old) || passed.has(now)) && LEAVES.test(before[index]!.text.mnemonic) && !next[index]!.some((to) => to !== index + 1)) return false;
    if (loses.includes(old)) continue; // the value ends here
    const isLost = wasLost || losesNow.includes(now);
    waiting.push(...next[index]!.map((to) => ({ index: to, isLost })));
  }
  return true;
}

/** They read registers that their text does not name, always some of the first eight. */
const HIDDEN = /^(?:cwde?|cdqe?|cqo|cbw|i?mul|i?div|rep.*|(?:movs|stos|lods|scas|cmps)[bwdq]|(?:lock )?cmpxchg.*|cpuid|xgetbv|leave|xlatb)$/;
const readsHidden = ({ text: { mnemonic, operands } }: Instruction) => HIDDEN.test(mnemonic) && !(mnemonic === "imul" && operands.includes(","));
const LAST = /^r(?:[89]|1\d)$/;
/** The next line does not run after it. */
const ENDS = /^(?:jmp|ret|ud2|hlt)$/;
/** It can leave the function. */
const LEAVES = /^(?:call|syscall|ret|jmp)$/;

/** The first operand is a register with 32 or 64 bits. */
const isWhole = ({ text: { operands } }: Instruction) => /^[01]$/.test(NAMES.get(operands.split(",")[0]!.trim())?.size ?? "");

const registersOf = ({ text }: Instruction) => (text.operands.match(NAME) ?? []).map((name) => NAMES.get(name)!.whole);

/** `writes`: one bit for each, in the order of the processor. */
const namesOf = (writes: number) => ORDER.filter((_, bit) => writes & (1 << bit));
