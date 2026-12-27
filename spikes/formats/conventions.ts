// PROTOTYPE. bun spikes/formats/conventions.ts [seed]: one description for four conventions, compared with the code that clang makes.
// Each function writes its arguments, in order, to volatile variables. The first register or place of the stack in each write is the place of the argument.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Type = { c: string; size: number; float: boolean } & ({ kind: "number" } | { kind: "record"; /** All its members are floats of one size: how many. */ floats: number });
type Place = { registers: string[] } | { stack: number } | { behind: Place };

interface Rules {
  general: string[]; floats: string[];
  /** An argument takes the register of its position, of both kinds. */
  byPosition: boolean;
  /** Bytes on the stack before the first argument, seen by the function when it starts. */
  stackStart: number;
  /** Each argument takes at least 8 bytes there. Apple packs them. */
  wholeWords: boolean;
  /** Where the function gets the address for a result in memory. null: as a first argument. */
  resultAddress: string | null;
  record(type: Type & { kind: "record" }): "general" | "floats" | "stack" | "pointer";
  /** When a record does not fit in the registers that are left, the later arguments cannot use them. */
  closesRegisters: boolean;
}
const X = (from: number, to: number, prefix: string) => Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${from + i}`);
const ARM: Rules = { general: X(0, 7, "x"), floats: X(0, 7, "v"), byPosition: false, stackStart: 0, wholeWords: true, resultAddress: "x8", closesRegisters: true, record: (t) => (t.floats > 0 && t.floats <= 4 ? "floats" : t.size > 16 ? "pointer" : "general") };
const TARGETS: Record<string, Rules> = {
  "x86_64-linux-gnu": { general: ["rdi", "rsi", "rdx", "rcx", "r8", "r9"], floats: X(0, 7, "xmm"), byPosition: false, stackStart: 8, wholeWords: true, resultAddress: null, closesRegisters: false, record: (t) => (t.size > 16 ? "stack" : t.float ? "floats" : "general") },
  "x86_64-windows-msvc": { general: ["rcx", "rdx", "r8", "r9"], floats: X(0, 3, "xmm"), byPosition: true, stackStart: 40, wholeWords: true, resultAddress: null, closesRegisters: false, record: (t) => ([1, 2, 4, 8].includes(t.size) ? "general" : "pointer") },
  "aarch64-linux-gnu": ARM,
  "arm64-apple-macos13": { ...ARM, wholeWords: false },
};

function assign(rules: Rules, parameters: Type[], result: Type | null): Place[] {
  let [general, floats, stack] = [0, 0, rules.stackStart];
  if (result?.kind === "record" && rules.resultAddress === null && ["stack", "pointer"].includes(rules.record(result))) { general++; if (rules.byPosition) floats++; }
  const onStack = (size: number, align: number): Place => {
    const unit = rules.wholeWords ? Math.max(8, align) : align;
    stack = Math.ceil(stack / unit) * unit;
    const place = { stack };
    stack += rules.wholeWords ? Math.ceil(size / 8) * 8 : size;
    return place;
  };
  return parameters.map((type): Place => {
    const how = type.kind === "number" ? (type.float ? "floats" : "general") : rules.record(type);
    if (how === "stack") return onStack(type.size, 8);
    const isFloat = how === "floats", pointer = how === "pointer";
    const count = pointer || type.kind === "number" ? 1 : isFloat ? (rules.general[0] === "x0" ? type.floats : Math.ceil(type.size / 8)) : Math.ceil(type.size / 8);
    const all = isFloat ? rules.floats : rules.general, used = isFloat ? floats : general;
    let place: Place;
    if (used + count <= all.length) {
      place = { registers: all.slice(used, used + count) };
      if (isFloat) floats += count; else general += count;
      if (rules.byPosition) floats = general = used + count;
    } else {
      if (rules.closesRegisters && count >= 1) { if (isFloat) floats = all.length; else general = all.length; }
      place = onStack(pointer ? 8 : type.size, type.kind === "record" && !pointer ? (type.float ? type.size / type.floats : 8) : pointer ? 8 : type.size);
    }
    return pointer ? { behind: place } : place;
  });
}

const TYPES: Type[] = [
  { kind: "number", c: "char", size: 1, float: false }, { kind: "number", c: "short", size: 2, float: false }, { kind: "number", c: "int", size: 4, float: false }, { kind: "number", c: "long long", size: 8, float: false },
  { kind: "number", c: "float", size: 4, float: true }, { kind: "number", c: "double", size: 8, float: true },
  { kind: "record", c: "struct s8", size: 8, float: false, floats: 0 }, { kind: "record", c: "struct s16", size: 16, float: false, floats: 0 }, { kind: "record", c: "struct s24", size: 24, float: false, floats: 0 }, { kind: "record", c: "struct d2", size: 16, float: true, floats: 2 },
];
let seed = Number(process.argv[2] ?? 1);
const random = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
const COUNT = 400;
const functions = Array.from({ length: COUNT }, () => ({ parameters: Array.from({ length: 1 + random(12) }, () => TYPES[random(TYPES.length)]!), result: random(4) === 0 ? TYPES[8]! : null }));
const first = (t: Type, i: number) => (t.kind === "number" ? `a${i}` : `a${i}.a`);
const typeOfFirst = (t: Type) => (t.kind === "number" ? t.c : t.floats ? "double" : "long long");
const source = `struct s8 { long long a; }; struct s16 { long long a, b; }; struct s24 { long long a, b, c; }; struct d2 { double a, b; };
${functions.map(({ parameters, result }, f) => `${parameters.map((t, i) => `volatile ${typeOfFirst(t)} g${f}_${i};`).join(" ")}
${result ? "struct s24" : "void"} f${f}(${parameters.map((t, i) => `${t.c} a${i}`).join(", ")}) { ${parameters.map((t, i) => `g${f}_${i} = ${first(t, i)};`).join(" ")} ${result ? "return (struct s24){0};" : ""} }`).join("\n")}`;

/** eax, ax and al are rax. */
const whole = (name: string) => { const x = name.replace("%", ""); if (/^[wx]\d+$/.test(x)) return `x${x.slice(1)}`; if (/^[bhsdqv]\d+$/.test(x)) return `v${x.slice(1)}`; if (/^r\d+[bwd]?$/.test(x)) return x.replace(/[bwd]$/, ""); const m = /^[er]?([abcd])[xl]$/.exec(x); if (m) return `r${m[1]}x`; const n = /^[er]?(si|di|bp|sp)l?$/.exec(x); return n ? `r${n[1]}` : x; };

function readAssembly(text: string): Map<string, Place> {
  const found = new Map<string, Place>();
  let known = new Map<string, Place>(), pushed = 0;
  const of = (register: string): Place => known.get(whole(register)) ?? { registers: [whole(register)] };
  for (const line of text.split("\n")) {
    if (/^_?f\d+:/.test(line)) { known = new Map(); pushed = 0; continue; }
    const t = line.trim().replace(/\s+/g, " ").replace(/\s*(?:# |;|\/\/).*$/, "");
    let m: RegExpExecArray | null;
    if (/^pushq/.test(t)) pushed += 8;
    else if ((m = /^subq \$(\d+), %rsp/.exec(t))) pushed += Number(m[1]);
    else if ((m = /^sub sp, sp, #(\d+)/.exec(t))) pushed += Number(m[1]);
    else if ((m = /^st[rp] .*\[sp, #-(\d+)\]!/.exec(t))) pushed += Number(m[1]);
    else if ((m = /^mov\w* (%\w+), _?(g\d+_\d+)\(%rip\)/.exec(t))) found.set(m[2]!, of(m[1]!));
    else if ((m = /^mov\w* (-?\d*)\((%\w+)\), (%\w+)/.exec(t))) known.set(whole(m[3]!), m[2] === "%rsp" ? { stack: Number(m[1] || 0) - pushed } : { behind: of(m[2]!) });
    else if ((m = /^mov\w* (%\w+), (%\w+)$/.exec(t))) known.set(whole(m[2]!), of(m[1]!));
    else if ((m = /^str\w* (\w+), \[x\d+, (?::lo12:)?_?(g\d+_\d+)(?:@PAGEOFF)?\]/.exec(t))) found.set(m[2]!, of(m[1]!));
    else if ((m = /^ldp (\w+), (\w+), \[sp(?:, #(\d+))?\]$/.exec(t))) { const at = Number(m[3] ?? 0) - pushed, size = /^[wsS]/.test(m[1]!) ? 4 : 8; known.set(whole(m[1]!), { stack: at }); known.set(whole(m[2]!), { stack: at + size }); }
    else if ((m = /^ldr\w* (\w+), \[(\w+)(?:, #(\d+))?\]$/.exec(t))) known.set(whole(m[1]!), m[2] === "sp" ? { stack: Number(m[3] ?? 0) - pushed } : { behind: of(m[2]!) });
    else if ((m = /^(?:f?mov) (\w+), (\w+)$/.exec(t))) known.set(whole(m[1]!), of(m[2]!));
    else if ((m = /^(?:adrp|adr) (\w+)/.exec(t))) known.delete(whole(m[1]!));
  }
  return found;
}
const show = (place: Place | undefined): string => (!place ? "?" : "registers" in place ? place.registers[0]! : "stack" in place ? `stack+${place.stack}` : `[${show(place.behind)}]`);

const folder = mkdtempSync(join(tmpdir(), "gander-conventions-"));
await Bun.write(join(folder, "a.c"), source);
await Promise.all(Object.entries(TARGETS).map(async ([target, rules]) => {
  const run = Bun.spawn(["/opt/homebrew/opt/llvm/bin/clang", "-target", target, "-O1", "-S", "-fno-asynchronous-unwind-tables", "-fomit-frame-pointer", "-ffreestanding", "-w", "-o", "-", "a.c"], { cwd: folder, stdout: "pipe", stderr: "pipe" });
  const [text, errors] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()]);
  if (await run.exited) return console.log(target, errors.slice(0, 400));
  const real = readAssembly(text);
  let right = 0; const wrong: string[] = []; let unread = 0;
  functions.forEach(({ parameters, result }, f) => assign(rules, parameters, result).forEach((place, i) => {
    const expected = show(real.get(`g${f}_${i}`)), ours = show(place);
    if (expected === "?") unread++;
    else if (expected === ours) right++;
    else wrong.push(`f${f}(${parameters.map(({ c }) => c).join(", ")})${result ? " -> s24" : ""} argument ${i}: clang ${expected}, ours ${ours}`);
  }));
  console.log(`${target}: ${right} right, ${wrong.length} wrong, ${unread} not read`);
  for (const line of wrong.slice(0, 4)) console.log("   ", line);
}));
rmSync(folder, { recursive: true });
