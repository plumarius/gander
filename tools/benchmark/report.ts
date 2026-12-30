/** The tables that compare both groups of tools. */
import type { Case } from "./cases.ts";
import type { Row } from "./grade.ts";
import type { Tools } from "./trial.ts";

const GROUPS: readonly Tools[] = ["gander", "usual"];

/** The one in the middle, because one very long trial must not hide the others. */
export function median(numbers: readonly number[]): number {
  const sorted = [...numbers].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? (sorted[half] ?? NaN) : ((sorted[half - 1] ?? NaN) + (sorted[half] ?? NaN)) / 2;
}

const thousands = (count: number) => `${Math.round(count / 1000)}k`;
const minutes = (seconds: number) => `${(seconds / 60).toFixed(1)}`;

function cells(rows: readonly Row[]): string[] {
  if (rows.length === 0) return ["", "", "", ""];
  const middle = (key: "seconds" | "written" | "commands") => median(rows.map((row) => row[key]));
  const finished = rows.filter((row) => !row.refused);
  const stopped = rows.length - finished.length;
  return [`${finished.filter((row) => row.solved).length}/${finished.length}${stopped ? ` and ${stopped} stopped` : ""}`, minutes(middle("seconds")), thousands(middle("written")), String(middle("commands"))];
}

/** The model that did the trial. When a safety check moved it to another one, the first. */
const modelOf = (row: Row) => row.models[0] ?? "(no model)";

function table(rows: readonly Row[], cases: readonly Case[]): string {
  const line = (name: string, level: string, own: readonly Row[]) =>
    `| ${[name, level, ...GROUPS.flatMap((tools) => cells(own.filter((row) => row.tools === tools)))].join(" | ")} |`;
  const titles = ["solved", "minutes", "written", "commands"];
  const rowsOf = (one: Case) => rows.filter((row) => row.case === one.name);
  return [
    `| case | level | ${GROUPS.flatMap((tools) => titles.map((title) => `${tools}: ${title}`)).join(" | ")} |`,
    `|${"---|".repeat(2 + GROUPS.length * titles.length)}`,
    ...cases.filter((one) => rowsOf(one).length > 0).map((one) => line(one.name, String(one.level), rowsOf(one))),
    line("all", "", rows),
  ].join("\n");
}

/** One table for each model, because a mix of two models says nothing about the tools. */
export function report(rows: readonly Row[], cases: readonly Case[]): string {
  return [...Map.groupBy(rows, modelOf)].map(([model, own]) => `## ${model}\n\n${table(own, cases)}`).join("\n\n");
}
