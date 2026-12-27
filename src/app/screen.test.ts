import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MAIN = join(import.meta.dir, "main.ts");
const HELLO = join(import.meta.dir, "../../tests/fixtures/elf/hello");

/** Runs gander in a terminal. */
function open(cwd: string, ...args: string[]) {
  let text = "";
  const waiting: { shows: RegExp; done: () => void }[] = [];
  const gander = Bun.spawn(["bun", MAIN, ...args], {
    cwd,
    env: { ...process.env, NODE_ENV: undefined, TERM: "xterm-256color", XDG_DATA_HOME: cwd, XDG_CACHE_HOME: cwd },
    terminal: { cols: 100, rows: 20, data(_, bytes) {
      text += Buffer.from(bytes).toString("latin1");
      for (const { shows, done } of waiting) if (shows.test(text)) done();
    } },
  });
  return {
    gander, type: (keys: string) => gander.terminal!.write(keys), text: () => text,
    /** Waits for a text, for an error, or for the end. */
    until: (shows: RegExp) => new Promise<void>((done) => {
      if (shows.test(text)) done();
      waiting.push({ shows: new RegExp(`${shows.source}|ERROR`), done });
      void gander.exited.then(() => done());
    }),
  };
}

test("the screen opens from any folder", async () => {
  const { gander, text, until } = open(tmpdir(), HELLO);
  await until(/sub_1001660/);
  gander.kill();
  await gander.exited;
  expect(text()).toContain("sub_1001660");
  expect(text()).not.toContain("ERROR");
}, 180_000);

test("without a file, the user chooses one of the project", async () => {
  const folder = await mkdtemp(join(tmpdir(), "gander-screen-"));
  const run = (...args: string[]) => Bun.spawn([process.execPath, MAIN, ...args], { cwd: folder, env: { ...process.env, XDG_DATA_HOME: folder, XDG_CACHE_HOME: folder }, stdout: "ignore", stderr: "ignore" }).exited;
  await run("project", "new");
  const empty = open(folder);
  expect(await empty.gander.exited).toBe(1);
  expect(empty.text()).toContain("has no files");

  await run("project", "add", HELLO, join(HELLO, "../values.so"));
  const chosen = open(folder);
  await chosen.until(/values\.so/);
  chosen.type("hello\r");
  await chosen.until(/sub_1001660/);
  expect(chosen.text()).toContain("sub_1001660");
  chosen.type("q");
  expect(await chosen.gander.exited).toBe(0);

  const closed = open(folder);
  await closed.until(/values\.so/);
  closed.type("\x03");
  expect(await closed.gander.exited).toBe(0);
  await rm(folder, { recursive: true });
}, 180_000);
