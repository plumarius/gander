import type { CType, Declarations, Definition, Field, Prototype } from "./declarations.ts";
import { renamed } from "./renamed.ts";

const KEYWORDS = new Set(["auto", "break", "case", "char", "const", "continue", "default", "do", "double", "else", "enum", "extern", "float", "for", "goto", "if", "inline", "int", "long", "register", "restrict", "return", "short", "signed", "sizeof", "static", "struct", "switch", "typedef", "union", "unsigned", "void", "volatile", "while", "bool", "true", "false", "nullptr", "constexpr", "typeof", "alignas", "alignof", "asm", "thread_local", "static_assert", "wchar_t"]);

/** The types that the metadata uses and does not describe. */
const OTHERS: Record<string, string> = { Guid: "GUID" };

/** Writes the types and functions of several files as one C source. When two files have the same name, the first file counts. */
export class CWriter {
  private readonly announced: string[] = [];
  private readonly types: string[] = [];
  private readonly bodies: string[] = [];
  private readonly state = new Map<string, "open" | "written">();
  readonly functions = new Set<string>();
  private readonly enumerators = new Set<string>();
  readonly problems: string[] = [];

  constructor(private readonly sources: readonly Declarations[]) {
    for (const source of sources) for (const [name, row] of source.byName) {
      const definition = this.ownerOf(name) === source ? source.define(row) : null;
      if (definition?.kind === "record") this.announced.push(`typedef ${definition.isUnion ? "union" : "struct"} ${name} ${name};`);
      if (definition?.kind === "interface") this.announced.push(`typedef struct ${name} ${name};`);
    }
  }


  write(): string {
    for (const source of this.sources) for (const name of source.byName.keys()) this.needType(name, true);
    const byName = Map.groupBy(this.sources.flatMap(({ functions }) => functions), ({ name }) => name);
    for (const source of this.sources) for (const { name, library, prototype } of source.functions) {
      if (!/^[A-Za-z_]\w*$/.test(name) || this.functions.has(name)) continue;
      this.functions.add(name);
      // Only the name would decide which one a program imports, as with `GetDeviceID` of tbs.dll and dsound.dll.
      if (byName.get(name)!.some((other) => other.library.toLowerCase() !== library.toLowerCase() && other.prototype.parameters.length !== prototype.parameters.length)) {
        this.problems.push(`${name} is different in two libraries`);
        continue;
      }
      // The file of a function is its library.
      this.bodies.push(`#line 1 "${library.toLowerCase()}"\n${this.signature(prototype, this.ownerOf(name) || this.enumerators.has(name) ? renamed(name) : name, source)} { for (;;); }`);
    }
    return [`typedef __WCHAR_TYPE__ wchar_t;`, `#line 1 "windows.h"`, ...this.announced, ...this.types, ...this.bodies, ""].join("\n");
  }

  private ownerOf(name: string): Declarations | undefined {
    return this.sources.find(({ byName }) => byName.has(name));
  }

  /** Writes a type before what uses it. `whole`: a pointer to a record does not need its members. */
  private needType(name: string, whole: boolean): void {
    const owner = this.ownerOf(name);
    if (!owner) {
      if (!this.state.has(name)) this.problems.push(`nothing describes ${name}`);
      this.announceOnce(name);
      return;
    }
    if (this.state.get(name) === "open") return;
    const definition = owner.define(owner.byName.get(name)!);
    if (this.state.has(name)) {
      // The other name of a record can come before its members.
      if (whole && definition.kind === "alias") this.declare(definition.of, "", owner, true);
      return;
    }
    if (!whole && (definition.kind === "record" || definition.kind === "interface")) return;
    this.state.set(name, "open");
    const text = this.define(name, definition, owner);
    this.types.push(text);
    this.state.set(name, "written");
    if (whole) this.needType(name, true);
  }

  private announceOnce(name: string): void {
    if (this.state.has(name)) return;
    this.state.set(name, "written");
    this.announced.push(`typedef struct ${name} ${name};`);
  }

  private define(name: string, definition: Definition, source: Declarations): string {
    switch (definition.kind) {
      case "alias": return `typedef ${this.declare(definition.of, name, source, false)};`;
      case "callback": return `typedef ${this.signature(definition.prototype, `(*${name})`, source)};`;
      case "enum": {
        const values = definition.values.map((entry) => {
          const isTaken = this.enumerators.has(entry.name) || this.ownerOf(entry.name);
          this.enumerators.add(entry.name);
          return `${isTaken ? renamed(entry.name) : entry.name} = ${literal(entry.value)}`;
        });
        const base = this.declare(definition.base, "", source, true);
        return values.length === 0 ? `typedef ${base} ${name};` : `typedef enum ${name} : ${base} { ${values.join(", ")} } ${name};`;
      }
      case "record": return packed(definition.pack, `${this.record(definition, name, source)};`);
      case "interface": {
        const table = `${name}Vtbl`;
        const taken = new Map<string, number>();
        const methods = this.methodsOf(definition, source).map(([method, prototype, owner]) => {
          const times = (taken.get(method) ?? 0) + 1;
          taken.set(method, times);
          const self = { name: "This", type: { kind: "pointer", to: { kind: "other", name } } as CType };
          return `${this.signature({ ...prototype, parameters: [self, ...prototype.parameters] }, `(*${safe(times > 1 ? `${method}_${times}` : method)})`, owner)};`;
        });
        return `struct ${table} { ${methods.join(" ")} };\nstruct ${name} { const struct ${table} *lpVtbl; };`;
      }
    }
  }

  /** With the ones of the interface that it extends, which come first in the table. */
  private methodsOf(definition: Extract<Definition, { kind: "interface" }>, source: Declarations): [string, Prototype, Declarations][] {
    const own = definition.methods.map(({ name, prototype }): [string, Prototype, Declarations] => [name, prototype, source]);
    const base = definition.base?.kind === "pointer" ? definition.base.to : definition.base;
    if (!base) return own;
    const name = base.kind === "own" ? source.nameOf(base.row) : base.kind === "other" ? base.name : "";
    const owner = this.ownerOf(name);
    const known = owner?.define(owner.byName.get(name)!);
    if (known?.kind !== "interface") {
      this.problems.push(`${name} is not an interface`);
      return own;
    }
    return [...this.methodsOf(known, owner!), ...own];
  }

  private record({ isUnion, align, fields }: Extract<Definition, { kind: "record" }>, name: string, source: Declarations): string {
    const members = fields.map((field) => this.member(field, source)).join(" ");
    return `${isUnion ? "union" : "struct"} ${align ? `__attribute__((aligned(${align}))) ` : ""}${name} { ${members} }`;
  }

  private member(field: Field, source: Declarations): string {
    // A type inside of this one has no name of its own that a program can use.
    let [type, counts] = [field.type, ""];
    for (; type.kind === "array"; type = type.of) counts += `[${type.count}]`;
    const inner = type.kind === "own" && source.byName.get(source.nameOf(type.row)) !== type.row ? this.insideOf(type.row, source) : null;
    if (inner) return `${inner}${/^(Anonymous\d*|_?DUMMY\w*NAME\d*)$/.test(field.name) ? "" : ` ${safe(field.name)}${counts}`};`;
    if (field.bits.length === 0) return `${this.declare(field.type, safe(field.name), source, true)};`;
    let next = 0;
    const base = this.declare(field.type, "", source, true);
    const bits = [...field.bits].sort((a, b) => a.start - b.start).flatMap(({ name, start, count }) => {
      const gap = start > next ? [`${base}: ${start - next};`] : [];
      next = start + count;
      return [...gap, `${base}${safe(name)}: ${count};`];
    });
    return bits.join(" ");
  }

  private insideOf(row: number, source: Declarations): string | null {
    const definition = source.define(row);
    return definition.kind === "record" ? this.record(definition, "", source) : null;
  }

  private signature({ returns, parameters, variadic }: Prototype, name: string, source: Declarations): string {
    const names = new Set<string>();
    const written = parameters.map((parameter, i) => {
      let text = safe(parameter.name || `a${i + 1}`);
      // A parameter with the name of a type hides it from the next ones.
      while (names.has(text) || this.ownerOf(text)) text += "_";
      names.add(text);
      return this.declare(parameter.type, text, source, false);
    });
    if (variadic) written.push("...");
    return this.declare(returns, `${name}(${written.join(", ") || "void"})`, source, false);
  }

  private declare(type: CType, inside: string, source: Declarations, whole: boolean): string {
    const before = type.isConst ? "const " : "";
    switch (type.kind) {
      case "base": return `${before}${type.name} ${inside}`;
      case "pointer": return this.declare(type.to, type.to.kind === "array" ? `(*${before}${inside})` : `*${before}${inside}`, source, false);
      case "array": return this.declare(type.isConst ? { ...type.of, isConst: true } : type.of, `${inside}[${type.count}]`, source, whole);
      case "callback": return this.signature(type.prototype, `(*${before}${inside})`, source);
      case "own": case "other": {
        const found = type.kind === "own" ? source.nameOf(type.row) : OTHERS[type.name] ?? type.name;
        // The old metadata has only PWSTR, and says "const" next to it.
        const name = type.isConst && (found === "PWSTR" || found === "PSTR") ? `PC${found.slice(1)}` : found;
        this.needType(name, whole);
        if (this.state.get(name) === "open" && !this.isAnnounced(name)) {
          this.problems.push(`${name} needs itself`);
          return `void *${inside}`;
        }
        return `${name === found ? before : ""}${name} ${inside}`;
      }
    }
  }

  private isAnnounced(name: string): boolean {
    const owner = this.ownerOf(name)!;
    const { kind } = owner.define(owner.byName.get(name)!);
    return kind === "record" || kind === "interface";
  }
}

const packed = (pack: number, text: string) => (pack === 0 ? text : `#pragma pack(push, ${pack})\n${text}\n#pragma pack(pop)`);

const safe = (name: string) => (KEYWORDS.has(name) ? `${name}_` : name.replace(/\W/g, "_"));

/** C reads the smallest number as minus a number that does not fit. */
const literal = (value: bigint) => (value === -(2n ** 63n) ? "(-0x7fffffffffffffffLL - 1)" : value < 0n ? `${value}LL` : `${value}ULL`);
