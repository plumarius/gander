import { join } from "node:path";
import { fetchMissing } from "../fetch.ts";
import { readEntries } from "../manifest.ts";
import { type Failure, runEach } from "../runEach.ts";
import type { TextMeasure } from "./measure.ts";

const EXPECTED = join(import.meta.dir, "../texts.json");

/** Compares the texts that are also addresses with texts.json. Somebody looked at those, so one that is gone is an error. Gives the exit code. */
export async function reportTexts(filter: string | undefined, update: boolean): Promise<number> {
  const entries = (await readEntries()).filter(({ name }) => !filter || name.includes(filter));
  const missing = await fetchMissing(entries);
  for (const [{ name }, problem] of missing) console.log(`not measured: ${name}: ${problem}`);
  const results = await runEach<TextMeasure | null>(join(import.meta.dir, "worker.ts"), entries.filter((entry) => !missing.has(entry)));
  const expected: Record<string, TextMeasure> = await Bun.file(EXPECTED).json().catch(() => ({}));

  const worse: string[] = [];
  const all: TextMeasure[] = [];
  for (const [{ name }, now] of [...results].sort(([a], [b]) => (a.name < b.name ? -1 : 1))) {
    if (isFailure(now)) worse.push(`${name}: ${now.error}`);
    else if (now) {
      if (filter) for (const [at, text] of Object.entries(now.doubtful)) console.log(`${name}: ${at} ${JSON.stringify(text)}`);
      const before = expected[name];
      for (const [at, text] of Object.entries(before?.doubtful ?? {})) if (now.doubtful[at] !== text) worse.push(`${name}: ${at} was ${JSON.stringify(text)}, and now it is a pointer`);
      if (before && now.texts + now.pointers < before.texts + before.pointers) worse.push(`${name}: ${before.texts + before.pointers} places looked like text, and now ${now.texts + now.pointers}`);
      if (before && now.pointers < before.pointers) worse.push(`${name}: ${before.pointers} pointers looked like text, and now ${now.pointers}`);
      all.push(expected[name] = now);
    }
  }
  if (update) await Bun.write(EXPECTED, `{\n${Object.entries(expected).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, measure]) => `${JSON.stringify(name)}: ${JSON.stringify(measure)}`).join(",\n")}\n}\n`);
  for (const line of worse) console.log(line);
  const total = (of: (file: TextMeasure) => number) => all.reduce((sum, file) => sum + of(file), 0);
  console.log(`${total(({ texts }) => texts)} texts, ${total(({ doubtful }) => Object.keys(doubtful).length)} of them are also addresses, and ${total(({ pointers }) => pointers)} pointers look like text`);
  console.log(`${all.length} files measured, ${worse.length} worse`);
  return worse.length > 0 && !update ? 1 : 0;
}

const isFailure = (result: TextMeasure | Failure | null): result is Failure => result !== null && "kind" in result;
