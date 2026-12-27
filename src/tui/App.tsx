import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useEffect, useSyncExternalStore } from "react";
import { pressKey } from "./keys.ts";
import { layOut } from "./model/layout.ts";
import type { Project } from "./model/project.ts";
import { Omnibox } from "./omnibox/Omnibox.tsx";
import { MemoryPanel } from "./run/MemoryPanel.tsx";
import { RunPanel } from "./run/RunPanel.tsx";
import { StackPanel } from "./stacks/StackPanel.tsx";
import { theme } from "./theme.ts";
import { DataView } from "./view/DataView.tsx";
import { FrameList } from "./view/FrameList.tsx";
import { FunctionList } from "./view/FunctionList.tsx";
import { Listing } from "./view/Listing.tsx";
import { StatusBar } from "./view/StatusBar.tsx";
import { TextInput } from "./view/TextInput.tsx";
import { UseList } from "./view/UseList.tsx";
import { ValueView } from "./view/ValueView.tsx";

/** How much of the height the memory has, below the code. */
const MEMORY_PART = 0.4;

export function App({ project }: { project: Project }) {
  useSyncExternalStore(project.subscribe, project.getVersion);
  const { active: workspace, stacks, libraries, runner } = project;
  const { width, height } = useTerminalDimensions();
  const { file, functionsShown, usesShown, omnibox, editor } = workspace;
  useKeyboard((key) => {
    const { active } = project; // it can be another one before the next draw
    if (active.omnibox === null && !active.editor.question && !runner.question && !stacks.question && !libraries.question) pressKey(key, active);
  });
  const message = file.kind === "opening" ? "Opening..." : file.kind === "failed" ? file.problem : file.start ? null : "This file has nothing in memory that gander can show.";
  const Main = { code: Listing, value: ValueView, data: DataView }[workspace.current?.kind ?? "code"];
  const Right = { uses: UseList, frame: FrameList }[workspace.right];
  const layout = layOut(width, { functionsShown, usesShown, sideShown: runner.view !== null || stacks.shown !== null });
  const memoryHeight = runner.memory.at === null ? 0 : Math.floor((height - 1) * MEMORY_PART);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `layout` is another object in each draw, and only these two of its numbers matter
  useEffect(() => workspace.setLayout(layout), [workspace, layout.main, layout.uses]);
  return (
    <box width={width} height={height} flexDirection="column" backgroundColor={theme.background}>
      <box height={height - 1} flexDirection="row">
        {message === null ? (
          <>
            {layout.functions > 0 ? <FunctionList workspace={workspace} width={layout.functions} height={height - 1} /> : null}
            <box width={layout.main} height={height - 1} flexDirection="column">
              <Main workspace={workspace} width={layout.main} height={height - 1 - memoryHeight} />
              {memoryHeight > 0 ? <MemoryPanel project={project} width={layout.main} height={memoryHeight} /> : null}
            </box>
            {layout.uses > 0 ? <Right workspace={workspace} width={layout.uses} height={height - 1} /> : null}
            {runner.view ? <RunPanel runner={runner} width={layout.side} height={height - 1} /> : null}
            {stacks.shown && !runner.view ? <StackPanel stacks={stacks} width={layout.side} height={height - 1} /> : null}
          </>
        ) : <text fg={theme.muted} padding={1}>{message}</text>}
      </box>
      <StatusBar workspace={workspace} />
      {omnibox !== null ? <Omnibox workspace={workspace} start={omnibox} width={width} height={height} /> : null}
      {editor.question ? <TextInput question={editor.question} onAnswer={(text) => void editor.answer(text)} onClose={() => editor.close()} width={width} height={height} /> : null}
      {runner.question ? <TextInput question={runner.question} onAnswer={(text) => void runner.answer(text)} onClose={() => runner.closeQuestion()} width={width} height={height} /> : null}
      {libraries.question ? <TextInput key={libraries.question.title} question={libraries.question} onAnswer={(text) => void libraries.answer(text)} onClose={() => libraries.closeQuestion()} width={width} height={height} /> : null}
      {stacks.question ? <TextInput question={stacks.question} onAnswer={(text) => void stacks.openLog(text)} onClose={() => stacks.closeQuestion()} width={width} height={height} /> : null}
    </box>
  );
}
