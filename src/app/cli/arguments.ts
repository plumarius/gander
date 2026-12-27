import { parseArgs } from "node:util";
import type { Problem } from "../commands/command.ts";
import { type Option, type OptionName, OPTIONS } from "./options.ts";
import { suggest } from "./suggest.ts";

const parse = (args: readonly string[]) => parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true });

export type Values = ReturnType<typeof parse>["values"];

/** `words`: what is not an option. `used`: the options that are there. */
export interface Given { values: Values; words: string[]; used: ReadonlySet<OptionName> }

/** Reads what somebody wrote. The messages of `parseArgs` are for programmers, so this finds the mistakes before it does. */
export function readArguments(texts: readonly string[]): Given | Problem {
  const { tokens } = parseArgs({ args: [...texts], options: OPTIONS, allowPositionals: true, strict: false, tokens: true });
  const used = new Set<OptionName>();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    const { name, rawName, value, inlineValue } = token;
    if (!isOption(name)) return { problem: unknown(name, rawName) };
    const option: Option = OPTIONS[name];
    if (option.type === "boolean" && value !== undefined) return { problem: `${rawName} takes no value` };
    if (option.type === "string" && (value === undefined || (!inlineValue && /^-./.test(value)))) return { problem: `${rawName} needs a value: ${rawName} ${option.value}${value === undefined ? "" : `. One that starts with - goes after =, such as ${`--${name}=${value}`}`}` };
    if (used.has(name) && !option.multiple && option.type === "string") return { problem: `${rawName} can only be there once` };
    used.add(name);
  }
  const { values, positionals } = parse(texts);
  return { values, words: positionals, used };
}

const isOption = (name: string): name is OptionName => Object.hasOwn(OPTIONS, name);

function unknown(name: string, written: string): string {
  if (/^-\d/.test(written)) return `${written} looks like an option. Put -- before negative numbers, such as -- ${written}`;
  if (/^-[^-]./.test(written) || !written.startsWith("--")) return `there is no option ${written}. A text that starts with - goes after --, such as -- -word`;
  const [near] = written.startsWith("--") ? suggest(name, Object.keys(OPTIONS)) : [];
  return `there is no option ${written}${near ? `. Did you mean --${near}?` : ""}`;
}

/** How many words come after the file, from a text such as `<address> [name]` or `[text ...]`. */
export function countOf(args: string): { least: number; most: number } {
  const words = args.match(/<[^>]+>|\[[^\]]+\]/g) ?? [];
  return { least: words.filter((word) => word.startsWith("<")).length, most: words.some((word) => /\.\.\.[>\]]$/.test(word)) ? Infinity : words.length };
}
