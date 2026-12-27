/** What a trial cost and did, from the transcript that Claude Code keeps of the agent. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Tools } from "./trial.ts";

export interface Work {
  /** More than one when Claude Code changed the model in the middle. */
  readonly models: readonly string[];
  /** A safety check of the model stopped it. It says nothing about the tools, so the report counts it apart. */
  readonly refused: boolean;
  /** In seconds since 1970. */
  readonly started: number;
  readonly seconds: number;
  /** What the agent wrote, also when it thinks. */
  readonly written: number;
  /** What it read for the first time. */
  readonly read: number;
  /** What it read again from the cache, once for each step. */
  readonly cached: number;
  readonly steps: number;
  /** Commands that may break the rules. A person looks at each one. */
  readonly suspicious: readonly string[];
}

interface Usage { input_tokens: number; output_tokens: number; cache_creation_input_tokens: number; cache_read_input_tokens: number }
interface Line {
  readonly type: string;
  readonly timestamp?: string;
  readonly message?: { id: string; model: string; stop_reason?: string | null; usage?: Usage; content: string | { type: string; name?: string; input?: Record<string, unknown> }[] };
}

const OUTSIDE = /\b(curl|wget|git clone|pip install|claude|WebSearch|WebFetch)\b|https?:|\.claude\/|workspace\//;
const OTHERS: Record<Tools, RegExp> = {
  gander: /(^|[\s;|&(])(objdump|gdb|lldb|(?<!gander |\$\w+ )strings|readelf|nm|r2|radare2|docker|analyzeHeadless|ssh)\s|\b(angr|capstone|pwntools|elftools|lief)\b/,
  usual: /\bgander\s+(function|code|run|emulate|info|strings|skill)\b|\bssh\b|analyzeHeadless/,
};

export function readWork(file: string, tools: Tools, folder: string): Work {
  const lines: Line[] = readFileSync(file, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  const usage = new Map<string, Usage>();
  const suspicious: string[] = [];
  // The rows are in the repo, and the answers are not.
  const answer = existsSync(join(folder, "answer.txt")) ? readFileSync(join(folder, "answer.txt"), "utf8").trim() : "";
  const models = new Set<string>();
  let refused = false;
  for (const { type, message } of lines) {
    if (type !== "assistant" || !message) continue;
    if (message.usage) usage.set(message.id, message.usage);
    models.add(message.model);
    refused ||= message.stop_reason === "refusal";
    for (const part of typeof message.content === "string" ? [] : message.content) {
      if (part.type !== "tool_use") continue;
      const text = String(part.input?.command ?? JSON.stringify(part.input));
      // Claude Code keeps a long answer of a tool in a file, and the agent reads it there.
      const paths = text.replaceAll(folder, "").replace(/\S*\/tool-results\b\S*/g, "");
      if (OUTSIDE.test(`${part.name} ${paths}`) || OTHERS[tools].test(paths) || /\/state\/|\.\.\/(?!bin\b)[a-z]|scratchpad/.test(paths)) suspicious.push(`${part.name}: ${(answer ? text.replaceAll(answer, "<answer>") : text).slice(0, 300)}`);
    }
  }
  const sum = (key: keyof Usage) => [...usage.values()].reduce((total, one) => total + (one[key] ?? 0), 0);
  // Other lines can have the time of something that the agent got from the session that started it.
  const times = lines.flatMap(({ type, timestamp }) => ((type === "user" || type === "assistant") && timestamp ? [Date.parse(timestamp)] : []));
  return {
    models: [...models],
    refused,
    started: Math.floor(Math.min(...times) / 1000),
    seconds: Math.round((Math.max(...times) - Math.min(...times)) / 1000),
    written: sum("output_tokens"),
    read: sum("input_tokens") + sum("cache_creation_input_tokens"),
    cached: sum("cache_read_input_tokens"),
    steps: usage.size,
    suspicious,
  };
}
