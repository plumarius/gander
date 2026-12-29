import { basename } from "node:path";
import type { Workspace } from "../model/workspace.ts";
import { theme } from "../theme.ts";

const HINTS = "^O go to   n name   ; comment   Enter follow   Esc back   q quit";
const EMULATOR_HINTS = "s step   o over   w out   b back   c continue   t to this row   p breakpoint   d end";
const CORE_HINTS = "] caller   [ called   alt+m memory   h bytes   d close";
const PROCESS_HINTS = "s step   o over   w out   c continue   t to this row   p breakpoint   d stop or end";

const RUN_HINTS = { emulator: EMULATOR_HINTS, process: PROCESS_HINTS, core: CORE_HINTS } as const;

export function StatusBar({ workspace: { path, file, editor, project: { runner, own } } }: { workspace: Workspace }) {
  const message = editor.message ?? runner.preparing;
  return (
    <box height={1} flexShrink={0} flexDirection="row" justifyContent="space-between" backgroundColor={theme.bar} paddingX={1} overflow="hidden">
      <box flexDirection="row" flexShrink={0}>
        <text fg={theme.bright} wrapMode="none">{basename(path)}</text>
        {file.kind === "open" ? (
          <text fg={theme.muted} wrapMode="none">
            {`  ${file.progress.functions.toLocaleString("en-US")} functions${file.progress.done ? "" : ", looking for more..."}`}
          </text>
        ) : null}
        {file.kind === "open" && file.refusal !== null ? <text fg={theme.data} wrapMode="none">{own?.has(path) ? "  changed after it was added, a takes the new version" : "  not in the project, a adds it"}</text> : null}
        {file.kind === "open" && file.diagnostics.length > 0 ? <text fg={theme.problem} wrapMode="none">{`  problems in the file: ${file.diagnostics.length}`}</text> : null}
      </box>
      <text fg={message ? theme.accent : theme.dim} wrapMode="none" paddingLeft={3}>{message ?? (runner.view ? RUN_HINTS[runner.view.kind] : HINTS)}</text>
    </box>
  );
}
