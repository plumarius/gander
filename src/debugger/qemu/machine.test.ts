import { afterAll, expect, test } from "bun:test";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findMachine, inMachine, machineName } from "./machine.ts";
import { imageName } from "./startQemu.ts";

const folder = await realpath(await mkdtemp(join(tmpdir(), "gander-")));
afterAll(() => rm(folder, { recursive: true }));

test("the machine gets the folders from the outside to the inside, and each fact as a word of its own", () => {
  const inside = { mounts: [{ from: "/a/b, \"c\"", to: "/a/b, \"c\"" }, { from: "/a", to: "/a" }], workdir: "/a", command: [] };
  expect(inMachine({ machine: "/m" }, { inside, user: { id: 501, group: 20 }, capabilities: ["KILL"], variables: { GANDER_GET: "/one\n/two" } })).toEqual([
    "/m", "run", "--user", "501:20", "--processes", "512", "--folder", "/a", "--share", "/a", "/a", "--share", "/a/b, \"c\"", "/a/b, \"c\"",
    "--capability", "KILL", "--variable", "GANDER_GET=/one\n/two", "--",
  ]);
});

test.skipIf(process.platform !== "darwin" || process.arch !== "arm64" || process.getuid!() === 0)("gander says why it does not use the machine", async () => {
  const image = await imageName();
  const why = async (built: string) => ((await findMachine(image, built)) as { problem: string }).problem;
  expect(await why(join(folder, "none"))).toContain("this makes it: bun tools/qemu/machine.ts");
  await Bun.write(join(folder, "old/name"), "ghcr.io/plumarius/gander-machine:000000000000\n");
  expect(await why(join(folder, "old"))).toContain("is from another version of gander");
  await Bun.write(join(folder, "broken/name"), `${await machineName(image)}\n`);
  await Bun.write(join(folder, "broken/gander-machine"), "#!/bin/sh\necho 'this Mac cannot' >&2\nexit 125\n");
  await chmod(join(folder, "broken/gander-machine"), 0o755);
  expect(await why(join(folder, "broken"))).toBe("this Mac cannot");
});
