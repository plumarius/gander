import { useKeyboard } from "@opentui/react";
import { useEffect, useRef, useState } from "react";
import { keyName } from "../keys.ts";
import { theme } from "../theme.ts";
import { Row } from "../view/Row.tsx";
import type { Result, Results } from "./results.ts";

const MAX_WIDTH = 90;
/** The border, the input and the line below the results. */
const FRAME_ROWS = 4;
const NOTHING: Results = { items: [], more: 0 };

export interface OmniboxStart { text: string }

interface FindBoxProps {
  /** The text at the start. Another object starts again. */
  start: OmniboxStart;
  placeholder: string;
  find: (text: string) => Promise<Results>;
  onChoose: (result: Result) => void;
  onClose: () => void;
  width: number;
  height: number;
}

/** An input over the rest of the screen, with what it finds for each text. */
export function FindBox({ start, placeholder, find, onChoose, onClose, width, height }: FindBoxProps) {
  const [text, setText] = useState(start.text);
  const [results, setResults] = useState(NOTHING);
  const [selected, setSelected] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  // The results of the last text, which can arrive after the user presses Enter.
  const latest = useRef(Promise.resolve(NOTHING));

  const type = (next: string, at = 0) => {
    setText(next);
    setProblem(null);
    const search = find(next);
    latest.current = search;
    void search.then((found) => {
      if (latest.current !== search) return;
      setResults(found);
      setSelected(Math.max(0, Math.min(at, found.items.length - 1)));
    });
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: `type` is another function in each draw, and only a new start searches again
  useEffect(() => type(start.text), [start]);

  const choose = (result: Result | undefined) => {
    if (!result) return;
    if (result.problem !== undefined) return setProblem(result.problem);
    onChoose(result);
  };
  const top = Math.max(0, Math.floor(height / 6));
  const rows = Math.max(1, Math.min(12, height - top - FRAME_ROWS - 1));
  const first = Math.max(0, selected - rows + 1);

  useKeyboard((key) => {
    const { items } = results;
    switch (keyName(key)) {
      case "escape": case "ctrl+c": case "ctrl+o": onClose(); break;
      case "up": setSelected(Math.max(0, selected - 1)); break;
      case "down": setSelected(Math.min(items.length - 1, selected + 1)); break;
      case "return": {
        const shown = results;
        void latest.current.then((found) => choose(found.items[found === shown ? selected : 0]));
        break;
      }
      case "ctrl+x": {
        const discard = items[selected]?.discard;
        if (!discard) return;
        discard();
        type(text, selected);
        break;
      }
      default: return;
    }
    key.preventDefault(); // the input has keys of its own
  });

  const chosen = results.items[selected];
  const below = note(text, results) ?? (chosen?.discard ? `${chosen.problem === undefined ? "Enter goes there   " : ""}^X discards the edit` : null);
  const boxWidth = Math.min(MAX_WIDTH, width - 4);
  return (
    <box position="absolute" top={0} left={0} width={width} height={height} zIndex={1} onMouseDown={onClose}>
      <box
        position="absolute" top={top} left={Math.floor((width - boxWidth) / 2)} width={boxWidth}
        border borderColor={theme.border} backgroundColor={theme.overlay} flexDirection="column"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <input
          focused value={text} onInput={(next) => type(next)} placeholder={placeholder}
          backgroundColor={theme.overlay} focusedBackgroundColor={theme.overlay} textColor={theme.bright} placeholderColor={theme.dim}
        />
        {results.items.slice(first, first + rows).map((result, i) => (
          <Row key={result.key} selection={first + i === selected ? "active" : "none"} onClick={() => choose(result)}>
            <box flexGrow={1} flexShrink={1} overflow="hidden"><Label label={result.label} positions={result.positions} /></box>
            <text fg={theme.dim} wrapMode="none" flexShrink={0} paddingLeft={2}>{result.detail}</text>
          </Row>
        ))}
        {problem !== null ? <text fg={theme.problem} wrapMode="word">{problem}</text> : below ? <text fg={theme.dim} wrapMode="none">{below}</text> : null}
      </box>
    </box>
  );
}

function note(text: string, { items, more }: Results): string | null {
  if (more > 0) return `and ${more.toLocaleString("en-US")} more`;
  return text !== "" && items.length === 0 ? "nothing found" : null;
}

function Label({ label, positions }: Pick<Result, "label" | "positions">) {
  const matched = new Set(positions);
  return (
    <text fg={theme.text} wrapMode="none" truncate>
      {Array.from(label, (character, i) => (matched.has(i) ? <b key={i} fg={theme.accent}>{character}</b> : character))}
    </text>
  );
}
