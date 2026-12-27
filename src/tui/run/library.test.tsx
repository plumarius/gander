import { afterEach, test } from "bun:test";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openScreen } from "../testScreen.tsx";

const FIXTURES = join(import.meta.dir, "../../../tests/fixtures/core");
let screen: Awaited<ReturnType<typeof openScreen>>;
let folder: string;
afterEach(async () => {
  await screen.close();
  await rm(folder, { recursive: true });
});

test("the variables of a library have the values of the process, also those of its calls", async () => {
  folder = await mkdtemp(join(tmpdir(), "gander-library-screen-"));
  for (const name of ["stateful", "libstate.so"]) await copyFile(join(FIXTURES, name), join(folder, name));
  await writeFile(join(folder, "core"), Bun.gunzipSync(await Bun.file(join(FIXTURES, "stateful.core.gz")).bytes()));
  screen = await openScreen(join(folder, "stateful"), { width: 150, height: 48 }, join(folder, "core"));
  await screen.until("given = 40"); // the call of the program
  await screen.type("[");
  await screen.until((text) => text.includes("times = 42") && !text.includes("given = 40"));
  await screen.type("g");
  await screen.typeAndEnter("counts");
  await screen.until((text) => text.includes("int counts[3]  in memory now") && text.includes("[2] = 42"));
}, 180_000);
