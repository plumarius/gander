import { expect, test } from "bun:test";
import { type FileNames, parseCondition, parseMemoryQuestion } from "../../engine/index.ts";
import { address } from "../../shared/index.ts";
import { COMMANDS } from "../commands/index.ts";
import { LEARN } from "../learn/learn.ts";
import { PROJECT_ACTIONS } from "../project/projectCommands.ts";
import { readExamples, readGuide, readTopic, TOPICS } from "../skill/guide.ts";
import { countOf, readArguments } from "./arguments.ts";
import { commandHelp } from "./help.ts";
import { COMMON, OPTIONS, SCREEN } from "./options.ts";
import { suggest } from "./suggest.ts";

const ANY_FILE: FileNames = { find: () => address(0x4000n), sizeAt: () => 8, has: () => true };

/** Such as `gander run ./a.out --if 'rdi>5'    # a comment`, as a shell reads it. */
const wordsOf = (line: string) => Array.from(line.replace(/\s+#.*$/, "").matchAll(/(?:'[^']*'|"[^"]*"|[^\s'"])+/g), ([word]) => word.replace(/'([^']*)'|"([^"]*)"/g, (_, single, double) => single ?? double)).slice(1);

test("each example of the guide is one that gander takes", async () => {
  const { examples } = await readExamples();
  expect(new Set(examples).size).toBe(examples.length);
  expect(examples.length).toBeGreaterThan(60);
  for (const line of examples) {
    const given = readArguments(wordsOf(line));
    if ("problem" in given) throw new Error(`${line}: ${given.problem}`);
    for (const read of given.values.read ?? []) expect([line, parseMemoryQuestion(read, ANY_FILE)]).toEqual([line, expect.not.objectContaining({ problem: expect.anything() })]);
    if (given.values.if !== undefined) expect([line, parseCondition(given.values.if, ANY_FILE)]).toEqual([line, { evaluate: expect.any(Function), encode: expect.any(Function) }]);
    const [name, ...rest] = given.words;
    if (name === "project") {
      const action = PROJECT_ACTIONS[rest[0] ?? ""];
      expect([line, [...given.used].filter((option) => !action || ![...action.options, ...COMMON].includes(option))]).toEqual([line, []]);
      const { least, most } = countOf(action!.args);
      expect([line, rest.length - 1 <= most && Math.max(0, rest.length - 1) >= least]).toEqual([line, true]);
      continue;
    }
    if (name === "learn") {
      expect([line, [...given.used].filter((option) => ![...LEARN.options, ...COMMON].includes(option))]).toEqual([line, []]);
      continue;
    }
    const command = COMMANDS[name!];
    if (!command) throw new Error(`${line}: there is no such command`);
    const { least, most } = countOf(command.args ?? "");
    expect([line, rest.length - 1 >= least && rest.length - 1 <= most]).toEqual([line, true]);
    expect([line, [...given.used].filter((option) => ![...(command.options ?? []), ...COMMON].includes(option))]).toEqual([line, []]);
  }
});

test("the guide says something about each command", async () => {
  const guide = [await readGuide(), ...(await Promise.all(TOPICS.map(readTopic)))].join("\n");
  expect(Object.keys(COMMANDS).filter((name) => !new RegExp(`gander ${name}\\b|\`${name}\``).test(guide))).toEqual([]);
});

test("the help of a command has only its options, and examples", async () => {
  const help = await commandHelp("emulate");
  expect(help).toStartWith("gander emulate <file> <function> [argument ...]\n");
  expect(help).toContain("--returns <name>=<number>");
  expect(help).toContain("  gander emulate ./a.out checksum text:hello 5\n");
  expect(help).not.toContain("--record");
  expect(help).toEndWith("gander skill emulate says more");
});

test("the guide is short, and says which topics there are", async () => {
  const guide = await readGuide();
  expect(guide.length).toBeLessThan(9000);
  expect(Array.from(guide.matchAll(/^- `(\w+)`: /gm), ([, topic]) => topic!).sort()).toEqual([...TOPICS]);
});

test("each option is for some command", () => {
  const has = new Set<string>([...COMMON, ...SCREEN, ...[...Object.values(COMMANDS), ...Object.values(PROJECT_ACTIONS), LEARN].flatMap(({ options }) => options ?? [])]);
  expect(Object.keys(OPTIONS).filter((name) => !has.has(name))).toEqual([]);
});

test("the text of the arguments says how many there are", () => {
  expect(countOf("")).toEqual({ least: 0, most: 0 });
  expect(countOf("<function> [argument ...]")).toEqual({ least: 1, most: Infinity });
  expect(countOf("[function] <text in C>")).toEqual({ least: 1, most: 2 });
});

test("a wrong word has the names that are near", () => {
  expect(suggest("strngs", Object.keys(COMMANDS))).toEqual(["strings"]);
  expect(suggest("func", Object.keys(COMMANDS))).toEqual(["functions", "function"]);
  expect(suggest("decompile", Object.keys(COMMANDS))).toEqual([]);
});

test("a wrong option says what is wrong", () => {
  const problem = (...texts: string[]) => readArguments(texts);
  expect(problem("--limt", "3")).toEqual({ problem: "there is no option --limt. Did you mean --limit?" });
  expect(problem("--limit")).toEqual({ problem: "--limit needs a value: --limit <number>" });
  expect(problem("--stdin", "--json")).toMatchObject({ problem: expect.stringContaining("--stdin needs a value") });
  expect(problem("--json=1")).toEqual({ problem: "--json takes no value" });
  expect(problem("--if", "rdi=1", "--if", "rsi=2")).toEqual({ problem: "--if can only be there once" });
  expect(problem("emulate", "a.out", "f", "-1")).toMatchObject({ problem: expect.stringContaining("Put -- before negative numbers") });
  expect(problem("emulate", "a.out", "f", "--", "-1")).toMatchObject({ words: ["emulate", "a.out", "f", "-1"] });
  expect(problem("--at", "main", "--at", "0x10")).toMatchObject({ values: { at: ["main", "0x10"] } });
});
