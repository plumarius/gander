#!/usr/bin/env bun
/** Compares the functions of the libc of gander with the ones of a real glibc. See README.md. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Compared, compareAll } from "./compare.ts";

const USAGE = `bun tools/same-libc/main.ts check [name ...]   compare with a real glibc and with known.json. It needs Docker
bun tools/same-libc/main.ts show <name ...>    all the lines that are different`;

/** Its glibc is 2.41. */
const IMAGE = "gcc:14";
const KNOWN: Record<string, { different: number; why: string }> = await Bun.file(join(import.meta.dir, "known.json")).json();

const [command, ...names] = process.argv.slice(2);
if (command === "check" || (command === "show" && names.length > 0)) process.exitCode = await compare(command === "show");
else console.log(USAGE);

async function compare(isShown: boolean): Promise<number> {
  const folder = await mkdtemp(join(tmpdir(), "gander-same-libc-"));
  try {
    const docker = Bun.spawn(["docker", "run", "--rm", "--platform", "linux/amd64", "--network", "none", "-v", `${import.meta.dir}:/tool:ro`, "-v", `${folder}:/out`, IMAGE, "sh", "/tool/build.sh", "/tool/cases", "/out"], { stdout: "inherit", stderr: "inherit" });
    if ((await docker.exited) !== 0) return 1;
    const all = await compareAll(folder, (name) => names.length === 0 || names.includes(name));
    if (all.length === 0) {
      console.log("no case has this name");
      return 1;
    }
    if (isShown) for (const each of all) show(each);
    return isShown ? 0 : report(all);
  } finally {
    await rm(folder, { recursive: true });
  }
}

function show({ name, different, stopped }: Compared) {
  console.log(`${name}: ${different.length} different${stopped === null ? "" : `, and ${stopped}`}`);
  for (const { real, ours } of different) console.log(`  glibc   ${real}\n  gander  ${ours}`);
}

/** The code that the command ends with: 1 when something is worse than in known.json. */
function report(all: readonly Compared[]): number {
  const worse = all.filter(({ name, different }) => different.length > (KNOWN[name]?.different ?? 0));
  const better = all.filter(({ name, different }) => different.length < (KNOWN[name]?.different ?? 0));
  for (const { name, different, stopped } of worse) console.log(`${name}: ${different.length} different, and known.json has ${KNOWN[name]?.different ?? 0}${stopped === null ? "" : `. ${stopped}`}`);
  for (const { name, different } of better) console.log(`${name}: only ${different.length} different. Change known.json`);
  console.log(`${all.length} functions, ${all.filter(({ different }) => different.length === 0).length} the same, ${worse.length} worse`);
  return worse.length > 0 ? 1 : 0;
}
