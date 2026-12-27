import type { ScrollBoxRenderable } from "@opentui/core";
import { useEffect, useRef, useState } from "react";
import type { LiveValue, RunCall, RunThread } from "../../engine/index.ts";
import { theme } from "../theme.ts";
import { Row } from "../view/Row.tsx";
import type { Runner } from "./runner.ts";
import { Variables } from "./Variables.tsx";

const TITLES = { emulator: "Emulator", process: "Process", core: "Core dump" } as const;
const LABEL_WIDTH = 7;
const OUTPUT_LINES = 5;
const MAX_CALLS = 10;
/** Of the other threads, before the user asks for all. */
const MAX_THREADS = 5;

const idOf = (call: number) => `run-call-${call}`;

/** The code that runs: why it stopped, its calls and their variables, its registers and its stack. */
export function RunPanel({ runner, width, height }: { runner: Runner; width: number; height: number }) {
  const { view, isRunning } = runner;
  const { kind, stopped, isBad, result, steps, registers, stack, threads, calls, output } = view!;
  const active = threads.length > 1 ? threads.find(({ isActive }) => isActive) : undefined;
  const list = useRef<ScrollBoxRenderable>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new stop also shows the call again, with the same number
  useEffect(() => list.current?.scrollChildIntoView(idOf(runner.call)), [runner.call, view]);
  return (
    <box width={width} height={height} overflow="hidden" flexDirection="column" backgroundColor={theme.sidebar}>
      <box height={1} flexShrink={0} flexDirection="row" justifyContent="space-between" backgroundColor={theme.bar} paddingX={1}>
        <text fg={theme.muted} wrapMode="none">{TITLES[kind]}</text>
        {steps === null ? null : <text fg={theme.dim} wrapMode="none">{`${steps.toLocaleString("en-US")} instructions`}</text>}
      </box>
      <text fg={isRunning ? theme.accent : isBad ? theme.problem : theme.text} flexShrink={0} wrapMode="word" paddingX={1}>{isRunning ? "it runs" : stopped}</text>
      {result === null ? null : <text fg={theme.bright} flexShrink={0} wrapMode="none" paddingX={1}>{`result ${result}`}</text>}
      <scrollbox ref={list} flexGrow={1}>
        {output === "" ? null : <Output text={output} />}
        {calls.length === 0 ? null : <Calls title={active ? `Calls of ${active.name}` : "Calls"} calls={calls} selected={runner.call} onOpen={(index) => runner.openCall(index)} />}
        {runner.variables.rows?.length ? <Variables rows={runner.variables.rows} runner={runner} /> : null}
        {active ? <Threads threads={threads.filter((thread) => thread !== active)} onOpen={(id) => void runner.openThread(id)} /> : null}
        <Values title="Registers" values={registers} onOpen={(value) => void runner.memory.follow(value)} />
        <Values title="Stack" values={stack} onOpen={(value) => void runner.memory.follow(value)} />
      </scrollbox>
    </box>
  );
}

/** The functions that did not return yet. A click goes to one, or asks for the file of its library. */
function Calls({ title, calls, selected, onOpen }: { title: string; calls: readonly RunCall[]; selected: number; onOpen: (index: number) => void }) {
  const [isAll, setAll] = useState(false);
  const shown = isAll ? calls : calls.slice(0, Math.max(MAX_CALLS, selected + 1));
  return (
    <box flexDirection="column" flexShrink={0} paddingTop={1}>
      <text fg={theme.dim} wrapMode="none" truncate paddingX={1}>{title}</text>
      {shown.map(({ at, where }, index) => (
        <Row key={index} id={idOf(index)} selection={index === selected ? "elsewhere" : "none"} onClick={() => onOpen(index)}>
          <text fg={at === null ? theme.dim : theme.text} wrapMode="none" truncate paddingX={1}>{where}</text>
        </Row>
      ))}
      <More count={calls.length - shown.length} onClick={() => setAll(true)} />
    </box>
  );
}

/** Shows the rest of a list. */
function More({ count, onClick }: { count: number; onClick: () => void }) {
  if (count === 0) return null;
  return (
    <Row selection="none" onClick={onClick}>
      <text fg={theme.dim} wrapMode="none" paddingX={1}>{`show ${count} more`}</text>
    </Row>
  );
}

/** The threads whose calls are not on the screen. A click shows those of one, and the next steps are of it. */
function Threads({ threads, onOpen }: { threads: readonly RunThread[]; onOpen: (id: string) => void }) {
  const [isAll, setAll] = useState(false);
  const shown = isAll ? threads : threads.slice(0, MAX_THREADS);
  return (
    <box flexDirection="column" flexShrink={0} paddingTop={1}>
      <text fg={theme.dim} wrapMode="none" paddingX={1}>Other threads</text>
      {shown.map(({ id, name }) => (
        <Row key={id} selection="none" onClick={() => onOpen(id)}>
          <text fg={theme.text} wrapMode="none" truncate paddingX={1}>{name}</text>
        </Row>
      ))}
      <More count={threads.length - shown.length} onClick={() => setAll(true)} />
    </box>
  );
}

/** The last lines that the program wrote. */
function Output({ text }: { text: string }) {
  return (
    <box flexDirection="column" flexShrink={0} paddingTop={1}>
      <text fg={theme.dim} wrapMode="none" paddingX={1}>Output</text>
      <text fg={theme.text} wrapMode="none" paddingX={1}>{text.trimEnd().split("\n").slice(-OUTPUT_LINES).join("\n")}</text>
    </box>
  );
}

/** A click goes to what a value points to. */
function Values({ title, values, onOpen }: { title: string; values: readonly LiveValue[]; onOpen: (value: string) => void }) {
  return (
    <box flexDirection="column" flexShrink={0} paddingTop={1}>
      <text fg={theme.dim} wrapMode="none" paddingX={1}>{title}</text>
      {values.map(({ label, value, meaning, changed }) => (
        <Row key={label} selection="none" onClick={() => { if (value.startsWith("0x")) onOpen(value); }}>
          <text fg={theme.muted} wrapMode="none" flexShrink={0} paddingLeft={1}>{label.padEnd(LABEL_WIDTH)}</text>
          <text fg={changed ? theme.accent : theme.text} wrapMode="none" flexShrink={0}>{value}</text>
          {meaning === null ? null : <text fg={theme.data} wrapMode="none" truncate paddingLeft={1}>{meaning}</text>}
        </Row>
      ))}
    </box>
  );
}
