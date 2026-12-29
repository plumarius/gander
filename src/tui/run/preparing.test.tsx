import { expect, test } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROGRAM } from "../../debugger/testServer.ts";
import { openScreen } from "../testScreen.tsx";

/** A folder with a Docker that has no image, cannot download it once a file `go` is there, and cannot build it. gander only looks at the PATH and at GANDER_MACHINE that it started with, so each test starts itself again. */
const folder = process.env.GANDER_TEST_DOCKER;

const SIZE = { width: 130, height: 48 };
const SAYS = "the screen says that the image is on its way also after a key, and then the error of Docker";
const ENDS = "a program that the user ends before the image is there does not come later";

test(SAYS, async () => {
  if (folder === undefined) return startAgain(SAYS);
  const screen = await openScreen(PROGRAM, SIZE, null, { server: "qemu" });
  await screen.until("Downloading the image with QEMU");
  await screen.type("j");
  expect(await screen.text()).toContain("Downloading the image with QEMU");
  await Bun.write(join(folder, "go"), "");
  await screen.until("no space left on device");
  await screen.escape();
  expect(await screen.text()).toContain("^O go to");
  await screen.close();
}, 180_000);

test(ENDS, async () => {
  if (folder === undefined) return startAgain(ENDS);
  const screen = await openScreen(PROGRAM, SIZE, null, { server: "qemu" });
  await screen.until("Downloading the image with QEMU");
  await screen.type("d");
  await screen.until("d again ends it");
  await screen.type("d");
  await Bun.write(join(folder, "go"), "");
  expect(await screen.until("^O go to")).not.toContain("Debug with qemu");
  await screen.close();
}, 180_000);

async function startAgain(name: string): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), "gander-"));
  const docker = "case $1 in image) exit 1 ;; pull) until [ -e \"$GANDER_TEST_DOCKER/go\" ]; do sleep 0.02; done; exit 1 ;; build) echo no space left on device >&2; exit 1 ;; esac";
  for (const [program, script] of [["docker", docker], ["bwrap", "exit 1"]] as const) {
    await Bun.write(join(folder, program), `#!/bin/sh\n${script}\n`);
    await chmod(join(folder, program), 0o755);
  }
  const again = Bun.spawn([process.execPath, "test", "--timeout", "180000", "-t", name, import.meta.path], { env: { ...process.env, GANDER_TEST_DOCKER: folder, GANDER_MACHINE: join(folder, "none"), PATH: `${folder}:${process.env.PATH}` }, stdout: "ignore", stderr: "pipe" });
  const said = await new Response(again.stderr).text();
  await rm(folder, { recursive: true });
  expect(await again.exited, said).toBe(0);
}
