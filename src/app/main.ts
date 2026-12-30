import { existsSync, statSync } from "node:fs";
import { libraryPlaces, NOT_THERE, type Project, shortPath } from "../engine/index.ts";
import type { Diagnostic } from "../shared/index.ts";
import { ask } from "./ask.ts";
import { countOf, readArguments, type Values } from "./cli/arguments.ts";
import { commandHelp, generalHelp, learnHelp, projectHelp, unknownCommand, usageOf } from "./cli/help.ts";
import { COMMON, type OptionName, SCREEN } from "./cli/options.ts";
import type { Problem } from "./commands/command.ts";
import { COMMANDS } from "./commands/index.ts";
import { learn, LEARN } from "./learn/learn.ts";
import { forTerminal, type Report, type Rows, toList, toText } from "./output.ts";
import { askProject } from "./project/askProject.ts";
import { actionUsage, currentProject, fileNamed, PROJECT_ACTIONS } from "./project/projectCommands.ts";
import { runSkill } from "./skill/skill.ts";

async function main(): Promise<number> {
  const given = readArguments(process.argv.slice(2));
  if ("problem" in given) return fail(given.problem);
  const { values, words: [name, word, ...args], used } = given;
  const command = name !== undefined && Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (name === undefined && !values.help && process.stdin.isTTY && process.stdout.isTTY) {
    const project = currentProject(values);
    if (project && "problem" in project) return fail(project.problem);
    if (project?.files.length === 0) return fail(`the project ${project.folder} has no files. gander project add <file> gives it one`);
    if (project) return wrongOption("the screen", used, SCREEN) ?? showScreen(null, values, project);
  }
  if (name === undefined || name === "help" || values.help) {
    const about = name === "help" ? word ?? "" : command || name === "project" || name === "learn" ? name ?? "" : "";
    if (about === "project") {
      console.log(await projectHelp());
      return 0;
    }
    if (about === "learn") {
      console.log(await learnHelp());
      return 0;
    }
    if (about && !Object.hasOwn(COMMANDS, about)) return fail(unknownCommand(about));
    console.log(about ? await commandHelp(about) : generalHelp());
    return 0;
  }
  if (name === "skill") {
    const answer = await runSkill(word === undefined ? [] : [word, ...args]);
    if (typeof answer === "object") return fail(answer.problem);
    console.log(answer);
    return 0;
  }
  if (name === "learn") {
    const wrong = wrongOption(name, used, [...LEARN.options, ...COMMON]) ?? wrongNumber(values);
    if (wrong !== null) return wrong;
    const answer = await learn(word === undefined ? [] : [word, ...args], values);
    return "problem" in answer ? fail(answer.problem) : print(answer, values, [], null, false);
  }
  if (name === "project") {
    const action = Object.hasOwn(PROJECT_ACTIONS, word ?? "") ? PROJECT_ACTIONS[word ?? ""]! : null;
    if (action === null) return fail(`there is no action ${word} for a project. gander help project shows them`);
    const wrong = wrongOption(["project", word].join(" ").trim(), used, [...action.options, ...COMMON]) ?? wrongCount(args, action.args, `project${word === undefined ? "" : ` ${word}`}`, actionUsage(word ?? "")) ?? wrongNumber(values);
    if (wrong !== null) return wrong;
    const diagnostics: Diagnostic[] = [];
    const done = await action.run(args, values, diagnostics);
    return "problem" in done ? fail(done.problem) : print(done.answer, values, diagnostics, done.project, false);
  }
  const project = currentProject(values);
  if (project && "problem" in project) return fail(project.problem);
  if (!command) {
    if (word !== undefined && Object.hasOwn(COMMANDS, word)) return fail(`the command goes first: gander ${[word, name, ...args].join(" ")}`);
    const file = word === undefined ? pathOf(name, project) : null;
    if (file === null) return fail(unknownCommand(name));
    if (typeof file === "object") return fail(file.problem);
    return wrongOption("the screen", used, SCREEN) ?? showScreen(file, values, project);
  }
  const wrong = wrongOption(name, used, [...(command.options ?? []), ...COMMON]);
  if (wrong !== null) return wrong;
  const path = word === undefined ? undefined : pathOf(word, project);
  if (path === null) {
    const file = args.find(existsSync);
    return fail(`there is no file ${word}${file === undefined ? "" : `. The file goes first: gander ${[name, file, word, ...args.filter((each) => each !== file)].join(" ")}`}`);
  }
  if (typeof path === "object") return fail(path.problem);
  const usage = usageOf(name, command);
  if (path === undefined) return needsMore(name, usage);
  const wrongWords = wrongCount(args, command.args ?? "", name, usage) ?? wrongNumber(values);
  if (wrongWords !== null) return wrongWords;
  const written = [values.output, values.record, ...[...values.get ?? [], ...values.read ?? []].filter((text) => text.includes("=")).map((text) => text.slice(text.indexOf("=") + 1))];
  const program = statSync(path);
  const itself = written.find((file) => {
    const there = file === undefined ? undefined : statSync(file, { throwIfNoEntry: false });
    return there?.ino === program.ino && there.dev === program.dev; // also with another name
  });
  if (itself !== undefined) return fail(`${itself} is the program, and gander never changes it. Choose another file to write`);

  const diagnostics: Diagnostic[] = [];
  const answer = await (statSync(path).isDirectory() ? askProject : ask)(command, path, args, values, project, diagnostics);
  return "problem" in answer ? fail(`${path}: ${answer.problem}`) : print(answer, values, diagnostics, project, command.needs === "process");
}

/** A file on the disk, or the one of the project with that name. null: there is none. */
function pathOf(name: string, project: Project | null): string | Problem | null {
  if (existsSync(name) && statSync(name).isFile()) return name;
  const file = project && fileNamed(project, name);
  if (!file) return existsSync(name) ? name : null;
  if ("problem" in file) return file;
  return existsSync(file.path) ? file.path : { problem: `${shortPath(project.folder, file.path)} of the project ${project.folder}: ${NOT_THERE}` };
}

/** `isList`: each row is a long one, that reads better from top to bottom. */
function print(answer: Rows | Report, values: Values, diagnostics: readonly Diagnostic[], project: Project | null, isList: boolean): number {
  const skip = Number(values.skip ?? 0);
  const end = skip + Number(values.limit ?? answer.usual ?? Infinity);
  const shown = "report" in answer ? [answer.report(skip, end)] : answer.slice(skip, end);
  // One more row says if there are more, when nobody counted them.
  const more = answer.length !== null ? Math.max(0, answer.length - end) : "slice" in answer && answer.slice(end, end + 1).length > 0 ? null : 0;
  if (values.json) {
    console.log(JSON.stringify({ answer: "report" in answer ? shown[0] : shown, more, project: project?.folder ?? null, diagnostics }, null, 2));
    return 0;
  }
  const text = shown.length === 0 ? `(nothing${"ifEmpty" in answer && answer.ifEmpty && answer.length === 0 ? `. ${answer.ifEmpty}` : ""})` : "report" in answer || isList ? shown.map((row) => toList(row, "report" in answer ? answer.short : [])).join("\n\n") : toText(shown);
  // Not with the answer, because there `gander functions a.out | grep parse` would hide it.
  const sayMore = () => { if (more !== 0) console.error(`(${more === null ? "there is" : more} more. --skip ${end} shows ${more === null ? "it" : "them"})`); };
  if (!process.stdout.isTTY) sayMore(); // the reader of a pipe is slower, so after the answer this would be in the middle of it
  console.log(forTerminal(text));
  if (process.stdout.isTTY) sayMore();
  for (const { part, problem } of diagnostics) console.error(forTerminal(`${part}: ${problem}`));
  if (project) console.error(forTerminal(`project: ${project.folder}`));
  return 0;
}

const isCount = (value: number) => Number.isInteger(value) && value > 0;
const NUMBERS = [
  ["seconds", (value: number) => value > 0, "a number over 0"],
  ["stops", isCount, "a whole number over 0"],
  ["limit", isCount, "a whole number over 0"],
  ["skip", (value: number) => value === 0 || isCount(value), "a whole number"],
] as const;

function wrongNumber(values: Values): number | null {
  const wrong = NUMBERS.find(([option, isRight]) => values[option] !== undefined && !isRight(Number(values[option])));
  return wrong ? fail(`--${wrong[0]} needs ${wrong[2]}, and ${values[wrong[0]]} is not one`) : null;
}

const needsMore = (what: string, usage: string) => fail(`${what} needs more: ${usage}\ngander help ${what.split(" ")[0]} says more`);

/** `declared`: the words that it has, such as `<address> [size]`. */
function wrongCount(words: readonly string[], declared: string, what: string, usage: string): number | null {
  const { least, most } = countOf(declared);
  if (words.length < least) return needsMore(what, usage);
  return words.length > most ? fail(`${words[most]} is too much for ${what}: ${usage}${most > 0 ? ". A text with spaces goes in quotes" : ""}`) : null;
}

function wrongOption(what: string, used: ReadonlySet<OptionName>, has: readonly OptionName[]): number | null {
  const wrong = [...used].find((option) => !has.includes(option));
  if (wrong === undefined) return null;
  const others = Object.entries(COMMANDS).filter(([, { options }]) => options?.includes(wrong)).map(([name]) => name);
  return fail(`${what} has no option --${wrong}.${others.length > 0 ? ` It is for ${others.join(", ")}.` : ""} ${what} has ${has.map((name) => `--${name}`).join(", ")}`);
}

/** `path`: null lets the user choose a file of the project. */
async function showScreen(path: string | null, values: Values, project: Project | null): Promise<number> {
  const places = [...(values.libraries ?? []), ...(project ? libraryPlaces(project) : [])];
  const missing = places.find((place) => !existsSync(place));
  if (missing !== undefined) return fail(`there is no file or folder ${missing}`);
  if (!process.stdin.isTTY || !process.stdout.isTTY) return fail(`the screen needs a terminal. Without one, use a command. gander help shows them`);
  // React is faster in this mode, and in the other one it stops the program when a list of props has a bigint.
  process.env.NODE_ENV = "production";
  // Outside of the folder of gander, Bun compiles JSX for the slower mode, and React does not have the function for it in this one.
  require("react/jsx-dev-runtime").jsxDEV = require("react/jsx-runtime").jsx;
  const { startTui } = await import("../tui/index.ts"); // the other commands start faster without it
  await startTui({ path, places, crashLog: values.crash ?? null, server: values.debug ?? null, onDisk: project });
  return 0;
}

function fail(message: string): number {
  console.error(forTerminal(message));
  return 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  // A file that cannot be read. Anything else is a bug and keeps its trace.
  if (!(error instanceof Error && "code" in error)) throw error;
  const { code, path } = error as NodeJS.ErrnoException;
  process.exitCode = fail(path === undefined ? error.message : code === "ENOENT" ? `there is no file ${path}` : `gander cannot read ${path}: ${error.message}`);
}
