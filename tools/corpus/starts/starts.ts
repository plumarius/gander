import { join } from "node:path";
import { fetchMissing } from "../fetch.ts";
import type { Downloaded } from "../manifest.ts";
import { runEach } from "../runEach.ts";

const EXPECTED = join(import.meta.dir, "../starts.json");
const STARTED = "started";

/** Runs the start of each DLL, and compares with starts.json. One that starts now and did not before is not an error. Gives the exit code. */
export async function reportStarts(filter: string | undefined, update: boolean): Promise<number> {
  const listed: Omit<Downloaded, "kind" | "why">[] = await Bun.file(join(import.meta.dir, "files.json")).json();
  const entries = listed.filter(({ name }) => !filter || name.includes(filter)).map((entry): Downloaded => ({ kind: "downloaded", why: [], ...entry }));
  const missing = await fetchMissing(entries);
  for (const [{ name }, problem] of missing) console.log(`not measured: ${name}: ${problem}`);
  const results = await runEach<string[]>(join(import.meta.dir, "worker.ts"), entries.filter((entry) => !missing.has(entry)));
  const expected: Record<string, string> = await Bun.file(EXPECTED).json().catch(() => ({}));

  const worse: string[] = [];
  const reasons = new Map<string, number>();
  for (const [{ name }, result] of [...results].sort(([a], [b]) => (a.name < b.name ? -1 : 1))) {
    if ("kind" in result) {
      worse.push(`${name}: ${result.error}`);
      continue;
    }
    const now = result.join(", ") || STARTED;
    if (filter) console.log(`${name}: ${now}`);
    if (expected[name] === STARTED && now !== STARTED) worse.push(`${name}: it started, and now: ${now}`);
    expected[name] = now;
    reasons.set(now, (reasons.get(now) ?? 0) + 1);
  }
  if (update) await Bun.write(EXPECTED, `${JSON.stringify(Object.fromEntries(Object.entries(expected).sort(([a], [b]) => (a < b ? -1 : 1))), null, 1)}\n`);
  for (const line of worse) console.log(line);
  for (const [reason, count] of [...reasons].sort(([, a], [, b]) => b - a)) console.log(`${count} ${reason}`);
  console.log(`${results.size} DLLs measured, ${worse.length} worse`);
  return worse.length > 0 && !update ? 1 : 0;
}
