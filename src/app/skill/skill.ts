import { existsSync } from "node:fs";
import { mkdir, rm, rmdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { readGuide, readTopic, TOPICS } from "./guide.ts";

const MARK = `Installed by "gander skill setup"`;
/** How an agent runs this gander, when it is not installed with its name. */
const COMMAND = Bun.which("gander") ? "gander" : Bun.env.GANDER_LAUNCHER ?? `${process.execPath} --config=/dev/null --no-env-file ${Bun.main}`;

const STUB = `---
name: gander
description: Use the gander CLI to read, understand, annotate, run, emulate and fuzz x86-64 ELF binaries - disassembly with names and types, callers and callees, crashes, stops and system calls of a program in QEMU, and one function alone in an emulator, also with many inputs to find bugs.
---
<!-- ${MARK}. Remove it with "gander skill remove". -->

Run \`${COMMAND} skill\` and follow the guide it prints. The guide comes from the
installed gander, so it describes the commands available in that version.
`;

/** Prints the guide for agents or one of its topics, or puts in a folder of skills the file that leads to it. */
export async function runSkill([action, folder = join(homedir(), ".claude/skills")]: readonly string[]): Promise<string | { problem: string }> {
  const place = join(folder, "gander");
  const path = join(place, "SKILL.md");
  const isOther = existsSync(path) && !(await Bun.file(path).text()).includes(MARK);
  switch (action) {
    case undefined: {
      const guide = await readGuide();
      return COMMAND === "gander" ? guide : `Here, \`gander\` is \`${COMMAND}\`.\n\n${guide}`;
    }
    case "setup":
      if (isOther) return { problem: `${path} is not from gander` };
      await mkdir(place, { recursive: true });
      await Bun.write(path, STUB);
      return `Installed ${path}`;
    case "remove":
      if (isOther || !existsSync(path)) return { problem: `there is no skill of gander in ${folder}` };
      await rm(path);
      await rmdir(place).catch(() => {}); // the user has something else there
      return `Removed ${path}`;
    default:
      if (TOPICS.includes(action)) return readTopic(action);
      return { problem: `there is no page about ${action}. There is one about ${TOPICS.join(", ")}` };
  }
}
