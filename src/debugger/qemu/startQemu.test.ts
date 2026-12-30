import { afterAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, realpath, rm, stat, symlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { copyGiven, findImage, imageName, mount, nothingRuns, placeInside, prepareImage } from "./startQemu.ts";

const folder = await realpath(await mkdtemp(join(tmpdir(), "gander-")));
afterAll(() => rm(folder, { recursive: true }));

test("the container has the folder of the real program and the current one, under any name", async () => {
  const odd = join(folder, 'a,b:"c');
  await mkdir(odd);
  await Bun.write(join(odd, "program"), "");
  await symlink(join(odd, "program"), join(folder, "link"));
  const { mounts, workdir, command } = placeInside({ path: join(folder, "link"), input: null, peers: [], system: null }, "/copies", folder);
  expect(mounts).toEqual([{ from: odd, to: odd }, { from: folder, to: folder }, { from: "/copies", to: "/given" }]);
  expect(workdir).toBe(folder);
  // Docker reads the fields of CSV, and a name can have commas and quotes.
  expect(mount(odd, "/given")).toBe(`--mount=type=bind,"source=${folder}/a,b:""c",target=/given,readonly`);
  expect(command.slice(-2)).toEqual([join(folder, "link"), join(odd, "program")]); // its own name, and the file
});

test("the program does not get all the files of the user, and no folder hides those of the container", () => {
  for (const current of ["/", homedir()]) expect(placeInside({ path: process.execPath, input: null, peers: [], system: null }, "/copies", current).mounts).toHaveLength(2);
  const { mounts, workdir, command } = placeInside({ path: "/bin/sh", input: null, peers: [], system: null }, "/copies", "/usr/lib");
  expect(mounts).toContainEqual({ from: "/usr/lib", to: "/host/usr/lib" });
  expect(workdir).toBe("/host/usr/lib");
  expect(command.at(-1)).toStartWith("/host/");
});

test("the container gets new copies of the input and of what the peers say, because it can see the old size of a file", async () => {
  const [input, answer] = [join(folder, "input"), join(folder, "answer")];
  await Promise.all([Bun.write(input, "1"), Bun.write(answer, "2")]);
  const peers = [{ kind: "serve", protocol: "any", port: 80, files: [answer] }, { kind: "send", protocol: "udp", port: 8080, files: [input, answer] }] as const;
  const [given, other] = [await copyGiven(join(folder, "running"), input, peers, new Map([["libone.so.1", answer]])), await copyGiven(join(folder, "running"), null, [], new Map())];
  expect(await Promise.all(["input", "peer0-0", "peer1-0", "peer1-1", "libraries/libone.so.1"].map((name) => Bun.file(join(given, name)).text()))).toEqual(["1", "2", "1", "2", "2"]);
  expect(other).not.toBe(given);
  const { mounts, command } = placeInside({ path: "/bin/sh", input, peers, system: null }, given, folder);
  expect(mounts).toContainEqual({ from: given, to: "/given" });
  expect(command.slice(0, 3)).toEqual(["/usr/x86_64-linux-gnu", "/given/input", "serve any 80 /given/peer0-0\nsend udp 8080 /given/peer1-0 /given/peer1-1"]);
});

test("another user can read the libraries, and cannot see what else there is", async () => {
  const library = join(folder, "private.so");
  await Bun.write(library, "");
  await chmod(library, 0o600);
  const given = await copyGiven(join(folder, "running"), null, [], new Map([["private.so", library]]));
  const modes = await Promise.all(["", "libraries", "libraries/private.so"].map(async (name) => (await stat(join(given, name))).mode & 0o777));
  expect(modes).toEqual([0o711, 0o755, 0o644]);
});

test("the input can be /dev/null, or what `<(...)` of a shell gives", async () => {
  const pipe = join(folder, "pipe");
  await Bun.$`mkfifo ${pipe}`;
  const writer = Bun.spawn(["sh", "-c", 'echo hello > "$0"', pipe]); // the shell of Bun would wait here for the reader
  const given = await copyGiven(join(folder, "running"), pipe, [{ kind: "send", protocol: "any", port: 80, files: ["/dev/null"] }], new Map());
  expect(await writer.exited).toBe(0);
  expect(await Promise.all(["input", "peer0-0"].map((name) => Bun.file(join(given, name)).text()))).toEqual(["hello\n", ""]);
});

test("a Docker that does not answer is not one without the image", async () => {
  const fake = async (name: string, script: string) => {
    await Bun.write(join(folder, name), `#!/bin/sh\n${script}\n`);
    await chmod(join(folder, name), 0o755);
    return findImage(join(folder, name), "gander-qemu:1", 2);
  };
  expect(await Promise.all([fake("stuck", "exec sleep 60"), fake("without", "exit 1"), fake("with", "exit 0")])).toEqual(["noAnswer", "missing", "found"]);
});

test("the image is downloaded, and built only when nobody published it", async () => {
  const image = await imageName();
  const prepare = async (name: string, pull: string) => {
    const [program, log] = [join(folder, name), join(folder, `${name}.log`)];
    await Bun.write(program, `#!/bin/sh\necho "$1" >> '${log}'\ncase $1 in image) exit 1 ;; pull) ${pull} ;; esac\n`);
    await chmod(program, 0o755);
    expect(await prepareImage(program, () => {})).toBe(image);
    return (await Bun.file(log).text()).trim().split("\n");
  };
  expect(await prepare("published", "exit 0")).toEqual(["image", "pull"]);
  expect(await prepare("changed", "exit 1")).toEqual(["image", "pull", "build"]);
});

test("without Docker, the error says how to install it, and why the other way does not work", () => {
  const { problem } = nothingRuns({ name: "bubblewrap", problem: "it is not installed" });
  expect(problem).toMatch(/needs Docker or Podman, and none is installed\. Install one with: \S+/);
  expect(problem).toEndWith("gander can also use bubblewrap, but it is not installed");
});
