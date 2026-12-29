import { expect, test } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROGRAM } from "../../debugger/testServer.ts";
import { openScreen } from "../testScreen.tsx";

/** A folder with a Docker that has no image, cannot download it once a file `go` is there, and cannot build it. gander only looks for programs in the PATH that it started with, so the test starts itself again. */
const folder = process.env.GANDER_TEST_DOCKER;

test("the screen says that the image is on its way also after a key, and then the error of Docker", async () => {
  if (folder === undefined) return startAgain();
  const screen = await openScreen(PROGRAM, { width: 130, height: 48 }, null, { server: "qemu" });
  await screen.until("Downloading the image with QEMU");
  await screen.type("j");
  expect(await screen.text()).toContain("Downloading the image with QEMU");
  await Bun.write(join(folder, "go"), "");
  await screen.until("no space left on device");
  await screen.escape();
  expect(await screen.text()).toContain("^O go to");
  await screen.close();
}, 180_000);

async function startAgain(): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), "gander-"));
  const docker = "case $1 in image) exit 1 ;; pull) until [ -e \"$GANDER_TEST_DOCKER/go\" ]; do sleep 0.02; done; exit 1 ;; build) echo no space left on device >&2; exit 1 ;; esac";
  for (const [name, script] of [["docker", docker], ["bwrap", "exit 1"]] as const) {
    await Bun.write(join(folder, name), `#!/bin/sh\n${script}\n`);
    await chmod(join(folder, name), 0o755);
  }
  const again = Bun.spawn([process.execPath, "test", "--timeout", "180000", import.meta.path], { env: { ...process.env, GANDER_TEST_DOCKER: folder, PATH: `${folder}:${process.env.PATH}` }, stdout: "ignore", stderr: "pipe" });
  const said = await new Response(again.stderr).text();
  await rm(folder, { recursive: true });
  expect(await again.exited, said).toBe(0);
}
