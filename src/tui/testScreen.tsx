import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { RGBA } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { type Project as SavedOnDisk, readEdits, readProject, startEngine, writeProject } from "../engine/index.ts";
import { App } from "./App.tsx";
import { OwnProject } from "./model/ownProject.ts";
import { Project } from "./model/project.ts";
import { FUNCTIONS_WIDTH, type Panel } from "./model/layout.ts";

/** How often to look for something on the screen. A busy computer, such as the one of CI, needs seconds, and a real machine more than a recording of it. */
const TRIES = process.env.GANDER_RECORD === undefined ? 1000 : 2000;

/** Opens a fixture, or a file with its full path, on a screen for tests, with the real engine in its thread. */
export async function openScreen(fixture: string, size = { width: 110, height: 20 }, crashLog: string | null = null, { maxMemory = Infinity, dataFolder, server = null, own = null }: { maxMemory?: number; dataFolder?: string; server?: string | null; own?: SavedOnDisk | null } = {}) {
  let quits = 0;
  const opened: string[] = [];
  const path = resolve(import.meta.dir, "../../tests/fixtures/elf", fixture);
  const folder = await mkdtemp(join(tmpdir(), "gander-"));
  const folders = { data: dataFolder ?? join(folder, "data"), cache: join(folder, "cache") };
  const ownProject = own && new OwnProject(own, folders);
  const project = new Project({
    own: ownProject,
    startEngine(file, onEvent) {
      opened.push(basename(file));
      return startEngine(file, folders, ownProject && ownProject.now, onEvent, (message) => { throw new Error(message); });
    },
    saved: await readProject(folders.data, path), save: (saved) => writeProject(folders.data, saved), crashLog, server, maxMemory, quit: () => quits++,
  });
  const test = await testRender(<App project={project} />, { ...size, exitOnCtrlC: false });

  const text = async () => {
    await act(async () => { await test.renderOnce(); });
    await test.renderer.idle(); // the screen cannot be read while its output goes out, and the end of act can draw again
    return test.captureCharFrame();
  };
  /** Waits until the screen shows something, and gives the screen. */
  const until = async (shows: string | ((screen: string) => boolean)) => {
    const check = typeof shows === "string" ? (screen: string) => screen.includes(shows) : shows;
    for (let i = 0; i < TRIES; i++) {
      const screen = await text();
      if (check(screen)) return screen;
      await act(async () => { await Bun.sleep(10); });
    }
    throw new Error(`the screen never showed ${shows}:\n${await text()}`);
  };
  /** Waits for a text in one of the panels, and clicks on it. */
  const click = async (label: string | RegExp, place: Panel = "functions") => {
    const find = (line: string) => (place === "functions" ? line : line.slice(FUNCTIONS_WIDTH).padStart(line.length)).search(typeof label === "string" ? RegExp.escape(label) : label);
    const lines = (await until((screen) => screen.split("\n").some((line) => find(line) >= 0))).split("\n");
    const y = lines.findIndex((line) => find(line) >= 0);
    await act(async () => { await test.mockMouse.click(find(lines[y]!), y); });
  };
  /** The texts on screen with a background color. */
  const withBackground = async (color: string) => {
    await text();
    const wanted = RGBA.fromHex(color);
    return test.captureSpans().lines.flatMap(({ spans }) => spans.filter(({ bg }) => bg.equals(wanted)).map((span) => span.text));
  };
  return {
    text, until, click, withBackground,
    quits: () => quits,
    /** The files that were opened, each time. */
    opened,
    /** What another gander does with the same file. */
    edits: () => readEdits(path, folders, ownProject && ownProject.now),
    /** A key such as "g", or text to type. */
    type: (keys: string) => act(async () => { await test.mockInput.typeText(keys); }),
    /** Presses Enter before the screen can answer to the text. */
    typeAndEnter: (keys: string) => act(async () => { await test.mockInput.typeText(keys); test.mockInput.pressEnter(); }),
    enter: () => act(async () => { test.mockInput.pressEnter(); }),
    control: (key: string) => act(async () => { test.mockInput.pressKey(key, { ctrl: true }); }),
    alt: (key: string) => act(async () => { test.mockInput.pressKey(key, { meta: true }); }),
    /** A lone escape byte can start a longer key, so the terminal waits before it reports it. */
    escape: () => act(async () => { test.mockInput.pressEscape(); await Bun.sleep(50); }),
    close: () => act(async () => { await project.stop(); test.renderer.destroy(); await rm(folder, { recursive: true }); }),
  };
}
